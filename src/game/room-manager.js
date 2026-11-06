import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";

export class RoomError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function matches(value, expected) {
  if (typeof value !== "string" || !expected) return false;
  const a = Buffer.from(value), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export class RoomManager {
  constructor(manager) { this.manager = manager; this.current = null; this.busy = false; this.lastCode = null; }

  async create() {
    if (this.busy || this.current || this.manager.transitioning || this.manager.status !== "IDLE") {
      throw new RoomError(409, "Já existe uma sala ativa neste conjunto de pistas. Peça ao organizador para encerrá-la.");
    }
    this.busy = true;
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code;
    do { code = Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join(""); }
    while (code === this.lastCode);
    const room = { code, organizerToken: randomBytes(32).toString("hex"), participantToken: randomBytes(32).toString("hex") };
    this.current = room;
    try {
      await this.manager.start();
      this.lastCode = code;
      return this.membership("organizer");
    } catch (error) {
      this.current = null;
      throw error;
    } finally { this.busy = false; }
  }

  membership(role) {
    return { roomCode: this.current.code, role, accessToken: role === "organizer" ? this.current.organizerToken : this.current.participantToken, game: this.state() };
  }

  join(code) {
    if (this.busy) throw new RoomError(409, "A sala está sendo preparada. Tente novamente em instantes.");
    this.requireRoom(code);
    return this.membership("participant");
  }

  requireRoom(code) {
    if (typeof code !== "string" || !/^[A-Z2-9]{6}$/.test(code.trim().toUpperCase())) {
      throw new RoomError(400, "Informe um código de sala válido com 6 caracteres.");
    }
    if (!this.current || this.current.code !== code.trim().toUpperCase()) {
      throw new RoomError(404, "Sala não encontrada ou encerrada. Confira o código com o organizador.");
    }
  }

  authorize(code, token, organizerOnly = false) {
    this.requireRoom(code);
    if (matches(token, this.current.organizerToken)) return "organizer";
    if (!organizerOnly && matches(token, this.current.participantToken)) return "participant";
    throw new RoomError(403, organizerOnly ? "Somente o organizador pode encerrar esta sala." : "Acesso à sala inválido. Entre novamente com o código.");
  }

  state() { return { ...this.manager.publicState(), roomCode: this.current?.code ?? null }; }

  async end(code, token) {
    this.authorize(code, token, true);
    if (this.busy) throw new RoomError(409, "Aguarde a operação atual terminar.");
    this.busy = true;
    try {
      await this.manager.end("organizer");
      this.current = null;
    } finally { this.busy = false; }
  }
}
