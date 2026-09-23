import { checkpointTopics } from "../mqtt/topics.js";

export const GameStatus = Object.freeze({ IDLE: "IDLE", INITIALIZING: "INITIALIZING", RUNNING: "RUNNING", FINAL_STAGE: "FINAL_STAGE", COMPLETED: "COMPLETED" });

export class GameManager {
  constructor({ gameId, route, publish, record, finalStageEnabled = false }) {
    this.gameId = gameId;
    this.route = route;
    this.publish = publish;
    this.record = record;
    this.finalStageEnabled = finalStageEnabled;
    this.listeners = new Set();
    this.devices = new Map();
    this.resetState();
  }

  resetState() {
    this.status = GameStatus.IDLE;
    this.currentIndex = -1;
    this.completed = [];
    this.startedAt = null;
    this.lastEventAt = null;
    this.processed = new Map();
  }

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
      lastEventAt: this.lastEventAt,
      devices: Object.fromEntries([...this.devices].map(([id, device]) => [id, { ...device }])),
    };
  }

  async start() {
    this.resetState();
    this.status = GameStatus.INITIALIZING;
    this.startedAt = new Date().toISOString();
    await Promise.all(this.route.map(({ checkpointId }) => this.send(checkpointId, { type: "RESET" })));
    this.currentIndex = 0;
    this.status = GameStatus.RUNNING;
    await this.send(this.route[0].checkpointId, { type: "ACTIVATE" });
    await this.log({ event: "GAME_STARTED", accepted: true });
    this.emit();
    return this.publicState();
  }

  async end(reason = "operator") {
    await Promise.all(this.route.map(({ checkpointId }) => this.send(checkpointId, { type: "RESET" })));
    this.resetState();
    await this.log({ event: "GAME_ENDED", accepted: true, reason });
    this.emit();
  }

  async handleCapture(message) {
    const key = `${message.deviceId}:${message.seq}`;
    if (this.processed.has(key)) {
      const previous = this.processed.get(key);
      await this.ack(message.checkpointId, previous.accepted, previous.nextCheckpointId, previous.reason);
      return previous;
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
      else this.status = this.finalStageEnabled ? GameStatus.FINAL_STAGE : GameStatus.COMPLETED;
    }
    this.processed.set(key, result);
    this.lastEventAt = new Date().toISOString();
    await this.ack(message.checkpointId, accepted, result.nextCheckpointId, reason);
    if (accepted && result.nextCheckpointId) await this.send(result.nextCheckpointId, { type: "ACTIVATE" });
    await this.log({ ...message, event: "CAPTURE_REQUEST", accepted, reason });
    this.emit();
    return result;
  }

  async updateDevice(checkpointId, message) {
    this.devices.set(String(checkpointId), {
      online: message.type !== "OFFLINE",
      state: message.state ?? "UNKNOWN",
      lastSeenAt: new Date().toISOString(),
      wifiRssi: message.wifiRssi,
      freeHeap: message.freeHeap,
    });
    await this.log({ ...message, checkpointId, event: message.type });
    this.emit();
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
