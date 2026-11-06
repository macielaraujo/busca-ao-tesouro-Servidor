export function createMessageHandler(manager, { maxBytes = 4096 } = {}) {
  const ids = new Set(manager.route.map(({ checkpointId }) => checkpointId));
  return async (topic, raw, packet = {}) => {
    if (!Buffer.isBuffer(raw) || raw.length > maxBytes) return false;
    const parts = topic.split("/");
    if (parts.length !== 6 || parts[0] !== "treasure" || parts[1] !== "game" ||
        parts[2] !== manager.gameId || parts[3] !== "checkpoint") return false;
    const checkpointId = Number(parts[4]);
    if (!ids.has(checkpointId) || String(checkpointId) !== parts[4]) return false;
    let message;
    try { message = JSON.parse(raw.toString("utf8")); }
    catch { return false; }
    if (!message || typeof message !== "object" || Array.isArray(message)) return false;
    if ((message.gameId !== undefined && message.gameId !== manager.gameId) ||
        (message.checkpointId !== undefined && message.checkpointId !== checkpointId) ||
        (message.deviceId !== undefined && message.deviceId !== `cp-${checkpointId}`)) return false;
    if (parts[5] === "event" && message.type === "CAPTURE_REQUEST") {
      // Capturas retidas no broker não representam um novo pressionamento.
      if (packet.retain || message.gameId !== manager.gameId || message.checkpointId !== checkpointId ||
          message.deviceId !== `cp-${checkpointId}` || !Number.isSafeInteger(message.seq) || message.seq < 0) return false;
      await manager.handleCapture(message);
      return true;
    }
    if ((parts[5] === "status" || parts[5] === "telemetry") &&
        typeof message.type === "string") {
      await manager.updateDevice(checkpointId, message);
      return true;
    }
    return false;
  };
}
