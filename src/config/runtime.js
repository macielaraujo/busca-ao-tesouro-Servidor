export function readRuntimeConfig(env = process.env) {
  const integer = (name, fallback, min, max) => {
    const value = Number(env[name] ?? fallback);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${name} deve ser um inteiro entre ${min} e ${max}`);
    }
    return value;
  };
  const gameId = env.GAME_ID ?? "game-001";
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(gameId)) throw new Error("GAME_ID deve conter apenas letras, números, hífen ou sublinhado");
  const mqttUrl = env.MQTT_URL ?? "mqtt://127.0.0.1:1883";
  let parsed;
  try { parsed = new URL(mqttUrl); } catch { throw new Error("MQTT_URL inválida"); }
  if (!["mqtt:", "mqtts:", "ws:", "wss:"].includes(parsed.protocol)) throw new Error("Protocolo MQTT_URL inválido");
  if (env.FINAL_STAGE_ENABLED && !["true", "false"].includes(env.FINAL_STAGE_ENABLED)) throw new Error("FINAL_STAGE_ENABLED deve ser true ou false");
  return {
    port: integer("PORT", 3000, 1, 65535),
    gameId, mqttUrl,
    heartbeatTimeoutMs: integer("HEARTBEAT_TIMEOUT_MS", 15000, 1000, 3600000),
    commandTimeoutMs: integer("MQTT_COMMAND_TIMEOUT_MS", 10000, 100, 60000),
    trustProxy: integer("TRUST_PROXY", 0, 0, 5),
    finalStageEnabled: env.FINAL_STAGE_ENABLED === "true",
  };
}
