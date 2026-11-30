import { checkpointTopics } from "../mqtt/topics.js";

export const GameStatus = Object.freeze({ IDLE: "IDLE", INITIALIZING: "INITIALIZING", RUNNING: "RUNNING", FINAL_STAGE: "FINAL_STAGE", COMPLETED: "COMPLETED" });

export class GameManager {
  constructor({ gameId, route, publish, record, finalStageEnabled = false }) {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(gameId)) throw new Error("GAME_ID inválido");
    if (!Array.isArray(route) || route.length === 0 ||
        route.some(({ checkpointId }) => !Number.isInteger(checkpointId) || checkpointId < 1 || checkpointId > 65535) ||
        new Set(route.map(({ checkpointId }) => checkpointId)).size !== route.length) {
      throw new Error("A rota deve conter checkpoints únicos entre 1 e 65535");
    }
    this.gameId = gameId;
    this.route = route;
    this.publish = publish;
    this.record = record;
    this.finalStageEnabled = finalStageEnabled;
    this.listeners = new Set();
    this.devices = new Map();
    this._operations = Promise.resolve();
    this._round = 0;
    this._controlsPending = 0;
    this.resetState();
  }

  resetState() {
    this.status = GameStatus.IDLE;
    this.currentIndex = -1;
    this.completed = [];
    this.startedAt = null;
    this.finishedAt = null;
    this.lastEventAt = null;
    this.processed = new Map();
    this._lastResync = new Map();
  }

  get transitioning() { return this._controlsPending > 0; }

  onChange(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit() { const state = this.publicState(); this.listeners.forEach((listener) => listener(state)); }

  publicState() {
    const active = this.route[this.currentIndex];
    return {
      gameId: this.gameId,
      status: this.status,
      activeCheckpointId: active?.checkpointId ?? null,
      clue: active?.clue ?? null,
      currentStep: this.currentIndex < 0 ? 0 : this.currentIndex + 1,
      completedCount: this.completed.length,
      completed: [...this.completed],
      total: this.route.length,
      startedAt: this.startedAt,
      finishedAt: this.finishedAt,
      lastEventAt: this.lastEventAt,
      devices: Object.fromEntries([...this.devices].map(([id, device]) => [id, { ...device }])),
    };
  }

  _enqueue(action) {
    const operation = this._operations.then(action);
    this._operations = operation.catch(() => {});
    return operation;
  }

  _control(action) {
    ++this._round;
    ++this._controlsPending;
    return this._enqueue(async () => {
      try { return await action(); }
      finally { --this._controlsPending; }
    });
  }

  start() { return this._control(() => this._start()); }

  async _start() {
    this.resetState();
    this.status = GameStatus.INITIALIZING;
    try {
      for (const { checkpointId } of this.route) await this.send(checkpointId, { type: "RESET" });
      await this.send(this.route[0].checkpointId, { type: "ACTIVATE" });
      this.currentIndex = 0;
      this.startedAt = new Date().toISOString();
      this.status = GameStatus.RUNNING;
      await this.log({ event: "GAME_STARTED", accepted: true });
      this.emit();
      return this.publicState();
    } catch (error) {
      this.resetState();
      this.emit();
      throw error;
    }
  }

  end(reason = "operator") { return this._control(() => this._end(reason)); }

  async _end(reason) {
    for (const { checkpointId } of this.route) await this.send(checkpointId, { type: "RESET" });
    this.resetState();
    await this.log({ event: "GAME_ENDED", accepted: true, reason });
    this.emit();
  }

  handleCapture(message) {
    if (!message || !Number.isSafeInteger(message.seq) || message.seq < 0 ||
        !this.route.some(({ checkpointId }) => checkpointId === message.checkpointId) ||
        message.deviceId !== `cp-${message.checkpointId}` || message.gameId !== this.gameId) {
      return Promise.resolve({ accepted: false, reason: "invalid_capture", nextCheckpointId: null });
    }
    const round = this._round;
    const running = this.status === GameStatus.RUNNING && this._controlsPending === 0;
    return this._enqueue(() => this._handleCapture(message, round, running));
  }

  async _handleCapture(message, round, running) {
    if (round !== this._round) {
      const result = { accepted: false, reason: "game_not_running", nextCheckpointId: null };
      await this.ack(message.checkpointId, false, null, result.reason);
      return result;
    }
    const key = `${message.deviceId}:${message.seq}`;
    if (this.processed.has(key)) {
      const previous = this.processed.get(key);
      await this._deliverCapture(message, previous);
      return previous;
    }
    if (!running) {
      const result = { accepted: false, reason: "game_not_running", nextCheckpointId: null };
      await this.ack(message.checkpointId, false, null, result.reason);
      return result;
    }
    const expected = this.route[this.currentIndex]?.checkpointId;
    let accepted = false;
    let reason = "game_not_running";
    if (message.gameId !== this.gameId) reason = "game_id_mismatch";
    else if (this.status !== GameStatus.RUNNING) reason = "game_not_running";
    else if (message.checkpointId !== expected) reason = "unexpected_checkpoint";
    else if (message.deviceId !== `cp-${message.checkpointId}`) reason = "device_checkpoint_mismatch";
    else { accepted = true; reason = "accepted"; }

    const result = { accepted, reason, nextCheckpointId: null };
    if (accepted) {
      this.completed.push(expected);
      this.currentIndex += 1;
      const next = this.route[this.currentIndex];
      if (next) result.nextCheckpointId = next.checkpointId;
      else {
        this.status = this.finalStageEnabled ? GameStatus.FINAL_STAGE : GameStatus.COMPLETED;
        this.finishedAt = new Date().toISOString();
      }
    }
    // Só capturas aceitas são deduplicadas: uma tentativa fora de hora não
    // pode bloquear a mesma sequência quando a pista se tornar ativa.
    if (accepted) this.processed.set(key, result);
    this.lastEventAt = new Date().toISOString();
    try {
      await this._deliverCapture(message, result);
      await this.log({ ...message, event: "CAPTURE_REQUEST", accepted, reason });
    } finally { this.emit(); }
    return result;
  }

  async _deliverCapture(message, result) {
    try {
      await this.ack(message.checkpointId, result.accepted, result.nextCheckpointId, result.reason);
    } finally {
      // A ESP repete a captura até receber ACK. Essa repetição também recupera
      // ACTIVATE perdido, sem reativar pistas que já foram concluídas.
      if (result.accepted && result.nextCheckpointId && this.status === GameStatus.RUNNING &&
          this.route[this.currentIndex]?.checkpointId === result.nextCheckpointId) {
        await this.send(result.nextCheckpointId, { type: "ACTIVATE" });
      }
    }
  }

  async updateDevice(checkpointId, message) {
    if (!this.route.some((checkpoint) => checkpoint.checkpointId === checkpointId)) return;
    this.devices.set(String(checkpointId), {
      online: message.type !== "OFFLINE",
      state: message.state ?? "UNKNOWN",
      lastSeenAt: new Date().toISOString(),
      wifiRssi: message.wifiRssi,
      freeHeap: message.freeHeap,
    });
    await this.log({ ...message, checkpointId, event: message.type });
    this.emit();
    if (message.type === "HEARTBEAT" && message.state === "INACTIVE") this._resyncActive(checkpointId);
  }

  // Uma ESP que reinicia volta INACTIVE e não recupera o estado sozinha. Se o heartbeat
  // mostra INACTIVE na pista que deveria estar ativa, reenvia o ACTIVATE (a ESP ignora se já ativa).
  // Limitado a um reenvio a cada 5 s por pista e executado na mesma fila das capturas.
  _resyncActive(checkpointId) {
    if (this.status !== GameStatus.RUNNING || this._controlsPending > 0 ||
        this.route[this.currentIndex]?.checkpointId !== checkpointId) return;
    const now = Date.now();
    if (now - (this._lastResync.get(checkpointId) ?? 0) < 5000) return;
    this._lastResync.set(checkpointId, now);
    this._enqueue(async () => {
      if (this.status !== GameStatus.RUNNING || this._controlsPending > 0 ||
          this.route[this.currentIndex]?.checkpointId !== checkpointId) return;
      await this.send(checkpointId, { type: "ACTIVATE" });
      await this.log({ event: "ACTIVATE_RESYNC", checkpointId, accepted: true });
    }).catch(() => {});
  }

  markOffline(timeoutMs) {
    const now = Date.now();
    let changed = false;
    for (const device of this.devices.values()) {
      if (device.online && now - Date.parse(device.lastSeenAt) > timeoutMs) { device.online = false; changed = true; }
    }
    if (changed) this.emit();
  }

  async ack(checkpointId, accepted, nextCheckpointId, reason) {
    await this.send(checkpointId, { type: "CAPTURE_ACK", accepted, checkpointId, nextCheckpointId, reason });
  }

  async send(checkpointId, payload) {
    await this.publish(checkpointTopics(this.gameId, checkpointId).command, { gameId: this.gameId, checkpointId, serverTimestamp: new Date().toISOString(), ...payload });
  }

  async log(event) {
    const timestampServer = new Date().toISOString();
    // timestampLocalMs é uptime da ESP, não relógio UTC sincronizado; portanto
    // não pode ser subtraído do relógio do servidor sem uma etapa de sincronização.
    await this.record({ timestampServer, gameId: this.gameId, ...event });
  }
}
