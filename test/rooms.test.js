import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { GameManager } from "../src/game/game-manager.js";
import { createGameServer } from "../src/app.js";

async function setup(t, connected = true) {
  const commands = [];
  const manager = new GameManager({ gameId: "game-001", route: [{ checkpointId: 1, clue: "pista" }],
    publish: async (topic, message) => { commands.push({ topic, message }); }, record: async () => {} });
  const instance = createGameServer({ manager, isMqttConnected: () => connected, adminToken: "maintenance-test" });
  instance.server.listen(0, "127.0.0.1");
  await once(instance.server, "listening");
  t.after(() => new Promise((resolve) => instance.io.close(resolve)));
  const base = `http://127.0.0.1:${instance.server.address().port}`;
  const call = async (path, { method = "GET", body, token, rawBody, headers = {} } = {}) => {
    const response = await fetch(`${base}${path}`, { method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)) });
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  return { ...instance, manager, commands, call, base };
}

function socketClient(base, auth) {
  const socket = new WebSocket(`${base.replace("http", "ws")}/socket.io/?EIO=4&transport=websocket`);
  const messages = [];
  const waiters = [];
  socket.addEventListener("message", ({ data }) => {
    const message = String(data);
    messages.push(message);
    if (message.startsWith("0")) socket.send(`40${JSON.stringify(auth)}`);
    if (message === "2") socket.send("3");
    for (const waiter of [...waiters]) {
      if (waiter.predicate(message)) { clearTimeout(waiter.timer); waiter.resolve(message); waiters.splice(waiters.indexOf(waiter), 1); }
    }
  });
  return { socket, messages, waitFor: (predicate) => {
    const previous = messages.find(predicate);
    if (previous) return Promise.resolve(previous);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Socket event timeout")), 4000);
      waiters.push({ predicate, resolve, timer });
    });
  } };
}

test("mesmo APK cria como organizador, entra por código e impede participante de encerrar", async (t) => {
  const { call, manager, commands } = await setup(t);
  const created = await call("/api/rooms", { method: "POST" });
  assert.equal(created.status, 201);
  const owner = created.body;
  assert.equal(owner.role, "organizer");
  assert.match(owner.roomCode, /^[A-Z2-9]{6}$/);
  assert.equal(owner.game.roomCode, owner.roomCode);
  assert.ok(owner.game.startedAt);
  assert.equal((await call("/api/rooms", { method: "POST" })).status, 409);
  assert.equal((await call("/api/rooms/join", { method: "POST", body: { code: "BADBAD" } })).status, 404);
  const joined = await call("/api/rooms/join", { method: "POST", body: { code: ` ${owner.roomCode.toLowerCase()} ` } });
  assert.equal(joined.status, 200);
  assert.equal(joined.body.role, "participant");
  assert.notEqual(joined.body.accessToken, owner.accessToken);
  const root = `/api/rooms/${owner.roomCode}`;
  assert.equal((await call(root)).status, 403);
  assert.equal((await call(root, { token: joined.body.accessToken })).status, 200);
  const commandCount = commands.length;
  assert.equal((await call(`${root}/end`, { method: "POST", token: joined.body.accessToken })).status, 403);
  assert.equal(commands.length, commandCount);
  assert.equal(manager.status, "RUNNING");
  assert.equal((await call("/api/game/end", { method: "POST", token: joined.body.accessToken })).status, 403);
  assert.equal((await call("/api/game")).status, 403);
  assert.equal((await call(`${root}/end`, { method: "POST", token: owner.accessToken })).status, 204);
  assert.equal(manager.startedAt, null);
  assert.equal(manager.status, "IDLE");
  assert.equal((await call(root, { token: owner.accessToken })).status, 404);
  const next = (await call("/api/rooms", { method: "POST" })).body;
  assert.notEqual(next.roomCode, owner.roomCode);
  assert.notEqual(next.accessToken, owner.accessToken);
  assert.deepEqual(next.game.completed, []);
  assert.equal(next.game.finishedAt, null);
});

test("entrada valida formato, JSON e tamanho sem erro interno ou vazamento de credencial", async (t) => {
  const { call } = await setup(t);
  for (const code of [null, undefined, {}, [], 123, "", "abc", "AB3K7PTOOLONG"]) {
    const result = await call("/api/rooms/join", { method: "POST", body: { code } });
    assert.equal(result.status, 400);
    assert.equal(typeof result.body.message, "string");
  }
  assert.equal((await call("/api/rooms/join", { method: "POST", rawBody: '{"code":' })).status, 400);
  assert.equal((await call("/api/rooms/join", { method: "POST", body: { code: "A".repeat(5000) } })).status, 413);
  assert.equal((await call("/api/unknown")).status, 404);
});

test("criação simultânea não reinicia sala e falha MQTT libera reserva para tentar novamente", async (t) => {
  const { call, manager, rooms } = await setup(t);
  const originalPublish = manager.publish;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  t.after(() => release());
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  manager.publish = async () => { started(); await gate; };
  const first = call("/api/rooms", { method: "POST" });
  await entered;
  assert.equal((await call("/api/rooms", { method: "POST" })).status, 409);
  assert.equal((await call("/api/rooms/join", { method: "POST", body: { code: rooms.current.code } })).status, 409);
  release();
  const owner = (await first).body;
  manager.publish = async () => { throw new Error("broker disconnected"); };
  assert.equal((await call(`/api/rooms/${owner.roomCode}/end`, { method: "POST", token: owner.accessToken })).status, 503);
  assert.equal(rooms.current.code, owner.roomCode);
  assert.equal(rooms.busy, false);
  manager.publish = originalPublish;
  assert.equal((await call(`/api/rooms/${owner.roomCode}/end`, { method: "POST", token: owner.accessToken })).status, 204);
  manager.publish = async () => { throw new Error("broker disconnected"); };
  assert.equal((await call("/api/rooms", { method: "POST" })).status, 503);
  assert.equal(rooms.current, null);
  assert.equal(rooms.busy, false);
  manager.publish = originalPublish;
  assert.equal((await call("/api/rooms", { method: "POST" })).status, 201);
});

test("limite de tentativas de código não impede encerramento autenticado", async (t) => {
  const { call } = await setup(t);
  const owner = (await call("/api/rooms", { method: "POST" })).body;
  let limited;
  for (let i = 0; i < 31; i++) limited = await call("/api/rooms/join", { method: "POST", body: { code: "ZZZZZZ" } });
  assert.equal(limited.status, 429);
  assert.equal((await call(`/api/rooms/${owner.roomCode}/end`, { method: "POST", token: owner.accessToken })).status, 204);
});

test("papel enviado pelo participante não concede poder de organizador", async (t) => {
  const { call } = await setup(t);
  const owner = (await call("/api/rooms", { method: "POST" })).body;
  const joined = (await call("/api/rooms/join", { method: "POST", body: { code: owner.roomCode, role: "organizer" } })).body;
  assert.equal(joined.role, "participant");
  assert.equal((await call(`/api/rooms/${owner.roomCode}/end`, { method: "POST", token: joined.accessToken, body: { role: "organizer" } })).status, 403);
  assert.equal((await call("/api/game", { headers: { "X-Admin-Token": "maintenance-test" } })).status, 200);
});

test("Socket.IO exige acesso à sala, atualiza pistas e avisa encerramento", async (t) => {
  const { call, base, manager } = await setup(t);
  const owner = (await call("/api/rooms", { method: "POST" })).body;
  const participant = (await call("/api/rooms/join", { method: "POST", body: { code: owner.roomCode } })).body;
  const denied = socketClient(base, { code: owner.roomCode, token: "wrong" });
  t.after(() => denied.socket.close());
  await denied.waitFor((message) => message.startsWith("44"));
  assert.ok(!denied.messages.some((message) => message.includes('"game:state"')));
  const valid = socketClient(base, { code: owner.roomCode, token: participant.accessToken });
  t.after(() => valid.socket.close());
  const initial = await valid.waitFor((message) => message.includes('"game:state"'));
  assert.ok(initial.includes(owner.roomCode));
  await manager.handleCapture({ gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 1 });
  await valid.waitFor((message) => message.includes('"COMPLETED"'));
  const finishedAt = manager.finishedAt;
  assert.ok(finishedAt);
  await manager.updateDevice(1, { type: "HEARTBEAT" });
  assert.equal(manager.finishedAt, finishedAt);
  await call(`/api/rooms/${owner.roomCode}/end`, { method: "POST", token: owner.accessToken });
  await valid.waitFor((message) => message.includes('"room:closed"'));
});

test("MQTT indisponível impede criação e não deixa sala reservada", async (t) => {
  const { call, rooms } = await setup(t, false);
  assert.equal((await call("/api/rooms", { method: "POST" })).status, 503);
  assert.equal(rooms.current, null);
  const health = (await call("/health")).body;
  assert.equal(health.roomsVersion, 1);
  assert.equal(health.game, undefined);
});
