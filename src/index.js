import "dotenv/config";
import http from "node:http";
import cors from "cors";
import express from "express";
import mqtt from "mqtt";
import { Server as SocketServer } from "socket.io";
import { loadRoute } from "./config/checkpoints.js";
import { GameManager } from "./game/game-manager.js";
import { wildcard } from "./mqtt/topics.js";
import { EventStore } from "./persistence/event-store.js";
import { requireAdminToken } from "./admin-auth.js";

const port = Number(process.env.PORT ?? 3000);
const gameId = process.env.GAME_ID ?? "game-001";
const heartbeatTimeoutMs = Number(process.env.HEARTBEAT_TIMEOUT_MS ?? 15_000);
const mqttUrl = process.env.MQTT_URL ?? "mqtt://127.0.0.1:1883";
const mqttOptions = { reconnectPeriod: 2000 };
if (process.env.MQTT_USERNAME) mqttOptions.username = process.env.MQTT_USERNAME;
if (process.env.MQTT_PASSWORD) mqttOptions.password = process.env.MQTT_PASSWORD;
const app = express();
const server = http.createServer(app);
const corsOrigin = process.env.CORS_ORIGIN || "*";
const io = new SocketServer(server, { cors: { origin: corsOrigin } });
const mqttClient = mqtt.connect(mqttUrl, mqttOptions);
const store = new EventStore();

const manager = new GameManager({
  gameId,
  route: loadRoute(),
  finalStageEnabled: process.env.FINAL_STAGE_ENABLED === "true",
  record: (event) => store.record(event).catch((error) => console.error("event log failure", error)),
  publish: (topic, message) => new Promise((resolve, reject) => {
    mqttClient.publish(topic, JSON.stringify(message), { qos: 1 }, (error) => error ? reject(error) : resolve());
  }),
});

app.use(cors({ origin: corsOrigin }));
app.use(express.json({ limit: "32kb" }));
app.get("/health", (_, response) => response.json({ ok: true, mqttConnected: mqttClient.connected, game: manager.publicState() }));
app.get("/api/game", (_, response) => response.json(manager.publicState()));
app.post("/api/game/start", requireAdminToken, async (_, response, next) => {
  if (!mqttClient.connected) return response.status(503).json({ error: "MQTT broker unavailable" });
  try { response.status(201).json(await manager.start()); } catch (error) { next(error); }
});
app.post("/api/game/end", requireAdminToken, async (_, response, next) => {
  if (!mqttClient.connected) return response.status(503).json({ error: "MQTT broker unavailable" });
  try { await manager.end(); response.status(204).end(); } catch (error) { next(error); }
});
app.use((error, _, response, __) => {
  console.error(error);
  response.status(503).json({ error: "operation failed", detail: error.message });
});

manager.onChange((game) => io.emit("game:state", { type: "GAME_STATE", game }));
io.on("connection", (socket) => {
  socket.emit("game:state", { type: "GAME_STATE", game: manager.publicState() });
  socket.on("game:request-state", () => socket.emit("game:state", { type: "GAME_STATE", game: manager.publicState() }));
});

mqttClient.on("connect", () => {
  console.log(`MQTT connected; subscribing to ${wildcard(gameId)}`);
  mqttClient.subscribe(wildcard(gameId), { qos: 1 });
});
mqttClient.on("reconnect", () => console.log("MQTT reconnecting"));
mqttClient.on("error", (error) => console.error("MQTT error", error.message));
mqttClient.on("message", async (topic, raw) => {
  try {
    const message = JSON.parse(raw.toString("utf8"));
    const parts = topic.split("/");
    const checkpointId = Number(parts[4]);
    const channel = parts[5];
    if (!Number.isInteger(checkpointId)) return;
    if (channel === "event" && message.type === "CAPTURE_REQUEST") await manager.handleCapture(message);
    else if (channel === "status" || channel === "telemetry") await manager.updateDevice(checkpointId, message);
  } catch (error) {
    console.error("MQTT message ignored", topic, error.message);
  }
});

setInterval(() => manager.markOffline(heartbeatTimeoutMs), Math.min(heartbeatTimeoutMs, 5000)).unref();
server.listen(port, () => console.log(`Treasure server running on :${port}`));

function shutdown() {
  mqttClient.end();
  io.close();
  server.close(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
