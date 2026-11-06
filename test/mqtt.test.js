import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createPublisher } from "../src/mqtt/publisher.js";
import { createMessageHandler } from "../src/mqtt/message-handler.js";

class FakeClient extends EventEmitter {
  connected = true;
  messageId = 0;
  removed = [];
  publish(topic, body, options, callback) { this.messageId++; this.callback = callback; this.options = options; }
  getLastMessageId() { return this.messageId; }
  removeOutgoingMessage(id) { this.removed.push(id); }
}

test("publicação tem prazo e remove comando não confirmado da retransmissão", async () => {
  const client = new FakeClient();
  const publish = createPublisher(client, { timeoutMs: 15 });
  await assert.rejects(publish("topic", { type: "RESET" }), /timeout/);
  assert.deepEqual(client.removed, [1]);
  assert.equal(client.listenerCount("close"), 0);
  client.callback(); // Confirmação tardia não resolve a operação já expirada.
});

test("queda MQTT rejeita imediatamente; publicação confirmada limpa os listeners", async () => {
  const client = new FakeClient();
  const publish = createPublisher(client, { timeoutMs: 1000 });
  const pending = publish("topic", { type: "ACTIVATE" });
  client.connected = false;
  client.emit("close");
  await assert.rejects(pending, /connection closed/);
  await assert.rejects(publish("topic", {}), /unavailable/);
  assert.equal(client.messageId, 1);
  client.connected = true;
  const acknowledged = publish("topic", {});
  client.callback();
  await acknowledged;
  assert.equal(client.listenerCount("close"), 0);
  assert.equal(client.options.qos, 1);
  assert.equal(client.options.retain, false);
});

test("comandos aguardam assinatura MQTT estar pronta", async () => {
  const client = new FakeClient();
  await assert.rejects(createPublisher(client, { isReady: () => false })("topic", {}), /unavailable/);
  assert.equal(client.messageId, 0);
});

test("MQTT valida identidade e tópico, ignora JSON inválido e captura retida", async () => {
  const captures = [], devices = [];
  const handler = createMessageHandler({ gameId: "game-001", route: [{ checkpointId: 1 }],
    handleCapture: async (message) => captures.push(message),
    updateDevice: async (...args) => devices.push(args) });
  const topic = "treasure/game/game-001/checkpoint/1/event";
  const message = { gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 1, type: "CAPTURE_REQUEST" };
  const body = (value) => Buffer.from(JSON.stringify(value));
  assert.equal(await handler(topic, body(message), { retain: true }), false);
  assert.equal(await handler(topic, Buffer.from("invalid")), false);
  assert.equal(await handler(topic, body({ ...message, checkpointId: 2 })), false);
  assert.equal(await handler(topic, body({ ...message, seq: "1" })), false);
  assert.equal(await handler(topic.replace("game-001", "another-game"), body(message)), false);
  assert.equal(await handler(topic.replace("/1/", "/2/"), body(message)), false);
  assert.equal(await handler(topic, Buffer.alloc(4097)), false);
  assert.equal(captures.length, 0);
  assert.equal(await handler(topic, body(message)), true);
  assert.equal(captures.length, 1);
  assert.equal(await handler(topic.replace("event", "status"), body({ type: "OFFLINE" }), { retain: true }), true);
  assert.equal(await handler(topic.replace("event", "telemetry"), body({ type: "HEARTBEAT", state: "ACTIVE" })), true);
  assert.equal(devices.length, 2);
});
