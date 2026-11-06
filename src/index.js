import "dotenv/config";
import mqtt from "mqtt";
import { loadRoute } from "./config/checkpoints.js";
import { GameManager } from "./game/game-manager.js";
import { wildcard } from "./mqtt/topics.js";
import { EventStore } from "./persistence/event-store.js";
import { createGameServer } from "./app.js";
import { createPublisher } from "./mqtt/publisher.js";
import { createMessageHandler } from "./mqtt/message-handler.js";
import { readRuntimeConfig } from "./config/runtime.js";

const {
  port,
  gameId,
  heartbeatTimeoutMs,
  mqttUrl,
  commandTimeoutMs,
  trustProxy,
  finalStageEnabled,
} = readRuntimeConfig();
const mqttOptions = {
  reconnectPeriod: 2000,
  connectTimeout: 10000,
  clean: true,
};
if (process.env.MQTT_USERNAME) mqttOptions.username = process.env.MQTT_USERNAME;
if (process.env.MQTT_PASSWORD) mqttOptions.password = process.env.MQTT_PASSWORD;
const corsOrigin = process.env.CORS_ORIGIN || "*";
const mqttClient = mqtt.connect(mqttUrl, mqttOptions);
const store = new EventStore();
let mqttReady = false;
let subscriptionRevision = 0;

const manager = new GameManager({
  gameId,
  route: loadRoute(),
  finalStageEnabled,
  record: (event) =>
    store
      .record(event)
      .catch((error) => console.error("event log failure", error)),
  publish: createPublisher(mqttClient, {
    timeoutMs: commandTimeoutMs,
    isReady: () => mqttReady,
  }),
});

const { server, io } = createGameServer({
  manager,
  isMqttConnected: () => mqttReady && mqttClient.connected,
  adminToken: process.env.ADMIN_TOKEN ?? "",
  corsOrigin,
  trustProxy,
});

mqttClient.on("connect", () => {
  mqttReady = false;
  const revision = ++subscriptionRevision;
  console.log(`MQTT connected; subscribing to ${wildcard(gameId)}`);
  mqttClient.subscribe(wildcard(gameId), { qos: 1 }, (error, granted) => {
    if (revision !== subscriptionRevision) return;
    if (error || !granted?.length || granted.some(({ qos }) => qos === 128)) {
      console.error(
        "MQTT subscription failed; game commands remain unavailable",
      );
      return;
    }
    mqttReady = mqttClient.connected;
    console.log("MQTT subscription ready");
  });
});
mqttClient.on("close", () => {
  mqttReady = false;
  ++subscriptionRevision;
});
mqttClient.on("reconnect", () => console.log("MQTT reconnecting"));
mqttClient.on("error", (error) => console.error("MQTT error", error.message));
const handleMessage = createMessageHandler(manager);
mqttClient.on("message", async (topic, raw, packet) => {
  try {
    await handleMessage(topic, raw, packet);
  } catch (error) {
    console.error("MQTT message ignored", topic, error.message);
  }
});

const heartbeat = setInterval(
  () => manager.markOffline(heartbeatTimeoutMs),
  Math.min(heartbeatTimeoutMs, 5000),
);
heartbeat.unref();
server.listen(port, () => console.log(`Treasure server running on :${port}`));

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  mqttReady = false;
  clearInterval(heartbeat);
  const deadline = setTimeout(() => process.exit(1), 5000);
  deadline.unref();
  io.close(() =>
    mqttClient.end(true, () => {
      clearTimeout(deadline);
      process.exit(0);
    }),
  );
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
