import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { once } from "node:events";
import mqtt from "mqtt";
import { createPublisher } from "../src/mqtt/publisher.js";
import { createMessageHandler } from "../src/mqtt/message-handler.js";
import { GameManager } from "../src/game/game-manager.js";
import { createGameServer } from "../src/app.js";

// Broker mínimo local para testar o protocolo MQTT 3.1.1 com o MQTT.js real.
// Não conecta ao broker nem às ESPs da instalação.
async function brokerFixture(t) {
  const sockets = new Set();
  const commands = [];
  let acknowledge = true;
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    let pending = Buffer.alloc(0);
    socket.on("data", (data) => {
      pending = Buffer.concat([pending, data]);
      while (pending.length >= 2) {
        let remaining = 0, multiplier = 1, offset = 1, byte;
        do {
          if (offset >= pending.length) return;
          byte = pending[offset++]; remaining += (byte & 127) * multiplier; multiplier *= 128;
        } while (byte & 128);
        if (pending.length < offset + remaining) return;
        const type = pending[0] >> 4;
        const flags = pending[0];
        const packet = pending.subarray(offset, offset + remaining);
        pending = pending.subarray(offset + remaining);
        if (type === 1) socket.write(Buffer.from([0x20, 2, 0, 0]));
        else if (type === 8) socket.write(Buffer.from([0x90, 3, packet[0], packet[1], 1]));
        else if (type === 12) socket.write(Buffer.from([0xd0, 0]));
        else if (type === 14) socket.end();
        else if (type === 3) {
          const topicLength = packet.readUInt16BE(0);
          const topic = packet.subarray(2, 2 + topicLength).toString();
          const qos = (flags >> 1) & 3;
          const idOffset = 2 + topicLength;
          const body = packet.subarray(idOffset + (qos ? 2 : 0)).toString();
          commands.push({ topic, body: JSON.parse(body) });
          if (qos === 1 && acknowledge) socket.write(Buffer.from([0x40, 2, packet[idOffset], packet[idOffset + 1]]));
        }
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const client = mqtt.connect(`mqtt://127.0.0.1:${server.address().port}`, { reconnectPeriod: 0, connectTimeout: 1500 });
  client.on("error", () => {});
  t.after(async () => {
    await client.endAsync(true);
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  await once(client, "connect");
  return { client, sockets, commands, setAcknowledge: (value) => { acknowledge = value; },
    capture: (message) => {
      const topic = Buffer.from(`treasure/game/game-001/checkpoint/${message.checkpointId}/event`);
      const topicLength = Buffer.alloc(2); topicLength.writeUInt16BE(topic.length);
      const body = Buffer.concat([topicLength, topic, Buffer.from(JSON.stringify(message))]);
      let length = body.length;
      const encoded = [];
      do { let byte = length % 128; length = Math.floor(length / 128); if (length) byte |= 128; encoded.push(byte); } while (length);
      for (const socket of sockets) socket.write(Buffer.concat([Buffer.from([0x30, ...encoded]), body]));
    } };
}

test("HTTP da sala inicia pistas e captura chega pelo MQTT.js real", { timeout: 8000 }, async (t) => {
  const broker = await brokerFixture(t);
  const manager = new GameManager({ gameId: "game-001", route: [{ checkpointId: 1, clue: "pista" }],
    publish: createPublisher(broker.client, { timeoutMs: 1000 }), record: async () => {} });
  await broker.client.subscribeAsync("treasure/game/game-001/checkpoint/+/+", { qos: 1 });
  const handleMessage = createMessageHandler(manager);
  const instance = createGameServer({ manager, isMqttConnected: () => broker.client.connected });
  instance.server.listen(0, "127.0.0.1");
  await once(instance.server, "listening");
  t.after(() => new Promise((resolve) => instance.io.close(resolve)));
  const base = `http://127.0.0.1:${instance.server.address().port}`;
  const response = await fetch(`${base}/api/rooms`, { method: "POST" });
  assert.equal(response.status, 201);
  const owner = await response.json();
  assert.deepEqual(broker.commands.map(({ body }) => body.type), ["RESET", "ACTIVATE"]);
  const captured = new Promise((resolve, reject) => broker.client.once("message", (topic, raw, packet) =>
    handleMessage(topic, raw, packet).then(resolve, reject)));
  broker.capture({ gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 1, type: "CAPTURE_REQUEST" });
  await captured;
  const state = await (await fetch(`${base}/api/rooms/${owner.roomCode}`, { headers: { Authorization: `Bearer ${owner.accessToken}` } })).json();
  assert.equal(state.status, "COMPLETED");
  assert.ok(state.finishedAt);
  assert.equal(broker.commands.at(-1).body.type, "CAPTURE_ACK");
  const ended = await fetch(`${base}/api/rooms/${owner.roomCode}/end`, { method: "POST", headers: { Authorization: `Bearer ${owner.accessToken}` } });
  assert.equal(ended.status, 204);
  assert.equal(broker.commands.at(-1).body.type, "RESET");
});

test("comando expirado não é reenviado pelo MQTT.js após reconectar", { timeout: 8000 }, async (t) => {
  const broker = await brokerFixture(t);
  broker.setAcknowledge(false);
  const publish = createPublisher(broker.client, { timeoutMs: 70 });
  await assert.rejects(publish("treasure/game/game-001/checkpoint/1/cmd", { type: "RESET" }), /timeout/);
  broker.setAcknowledge(true);
  const reconnected = once(broker.client, "connect");
  broker.client.reconnect();
  await reconnected;
  await publish("treasure/game/game-001/checkpoint/1/cmd", { type: "ACTIVATE" });
  assert.deepEqual(broker.commands.map(({ body }) => body.type), ["RESET", "ACTIVATE"]);
});
