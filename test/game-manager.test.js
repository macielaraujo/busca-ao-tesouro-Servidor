import test from "node:test";
import assert from "node:assert/strict";
import { GameManager, GameStatus } from "../src/game/game-manager.js";

function setup() {
  const published = [];
  const records = [];
  const manager = new GameManager({
    gameId: "game-001",
    route: [{ checkpointId: 1, clue: "one" }, { checkpointId: 2, clue: "two" }],
    publish: async (topic, message) => published.push({ topic, message }),
    record: async (event) => records.push(event),
  });
  return { manager, published, records };
}

test("starts only the first checkpoint and advances on valid capture", async () => {
  const { manager, published } = setup();
  await manager.start();
  assert.equal(manager.publicState().activeCheckpointId, 1);
  assert.equal(published.at(-1).message.type, "ACTIVATE");
  const result = await manager.handleCapture({ gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 1, timestampLocalMs: 10 });
  assert.equal(result.accepted, true);
  assert.equal(manager.publicState().activeCheckpointId, 2);
  assert.equal(published.at(-1).message.type, "ACTIVATE");
});

test("rejects an out-of-order capture and handles duplicate idempotently", async () => {
  const { manager, published } = setup();
  await manager.start();
  const wrong = await manager.handleCapture({ gameId: "game-001", checkpointId: 2, deviceId: "cp-2", seq: 4 });
  assert.equal(wrong.accepted, false);
  const valid = { gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 5 };
  await manager.handleCapture(valid);
  const afterFirst = manager.publicState().completedCount;
  await manager.handleCapture(valid);
  assert.equal(manager.publicState().completedCount, afterFirst);
  const lastAck = published.filter(({ message }) => message.type === "CAPTURE_ACK").at(-1).message;
  assert.equal(lastAck.accepted, true);
  assert.equal(lastAck.nextCheckpointId, 2);
});

test("completes after the final valid capture", async () => {
  const { manager } = setup();
  await manager.start();
  await manager.handleCapture({ gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 1 });
  await manager.handleCapture({ gameId: "game-001", checkpointId: 2, deviceId: "cp-2", seq: 1 });
  assert.equal(manager.publicState().status, GameStatus.COMPLETED);
});

test("ends by resetting every checkpoint and clearing game progress", async () => {
  const { manager, published, records } = setup();
  await manager.start();
  await manager.handleCapture({ gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 1 });

  await manager.end("player");

  const state = manager.publicState();
  assert.equal(state.status, GameStatus.IDLE);
  assert.equal(state.currentStep, 0);
  assert.deepEqual(state.completed, []);
  assert.equal(published.at(-1).message.type, "RESET");
  assert.equal(records.at(-1).event, "GAME_ENDED");
});

test("ACK perdido é recuperado e não duplica a captura nem reativa pista concluída", async () => {
  const { manager, published } = setup();
  await manager.start();
  const originalPublish = manager.publish;
  let failAck = true;
  manager.publish = async (topic, message) => {
    if (message.type === "CAPTURE_ACK" && failAck) { failAck = false; throw new Error("ACK timeout"); }
    await originalPublish(topic, message);
  };
  const capture = { gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 11 };
  await assert.rejects(manager.handleCapture(capture), /ACK timeout/);
  assert.deepEqual(manager.completed, [1]);
  assert.equal(published.at(-1).message.type, "ACTIVATE");
  assert.equal((await manager.handleCapture(capture)).accepted, true);
  assert.deepEqual(manager.completed, [1]);
  await manager.handleCapture({ gameId: "game-001", checkpointId: 2, deviceId: "cp-2", seq: 1 });
  const commandsBefore = published.length;
  assert.equal((await manager.handleCapture(capture)).accepted, true);
  assert.equal(published.length, commandsBefore + 1);
  assert.equal(published.at(-1).message.type, "CAPTURE_ACK");
});

test("falha ao ativar próxima pista é recuperada pela repetição da captura", async () => {
  const { manager } = setup();
  await manager.start();
  const originalPublish = manager.publish;
  let failActivate = true;
  manager.publish = async (topic, message) => {
    if (message.type === "ACTIVATE" && failActivate) { failActivate = false; throw new Error("ACTIVATE timeout"); }
    await originalPublish(topic, message);
  };
  const capture = { gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 12 };
  await assert.rejects(manager.handleCapture(capture), /ACTIVATE timeout/);
  assert.equal((await manager.handleCapture(capture)).nextCheckpointId, 2);
  assert.deepEqual(manager.completed, [1]);
});

test("captura repetida da última pista continua recebendo ACK após concluir", async () => {
  const { manager } = setup();
  await manager.start();
  await manager.handleCapture({ gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 1 });
  const last = { gameId: "game-001", checkpointId: 2, deviceId: "cp-2", seq: 1 };
  await manager.handleCapture(last);
  const finished = manager.finishedAt;
  assert.equal((await manager.handleCapture(last)).accepted, true);
  assert.equal(manager.finishedAt, finished);
});

test("capturas antigas não atravessam encerramento e início concorrentes", async () => {
  const { manager, published } = setup();
  await manager.start();
  const oldCapture = manager.handleCapture({ gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 21 });
  const ending = manager.end();
  const starting = manager.start();
  await Promise.all([oldCapture, ending, starting]);
  assert.deepEqual(manager.completed, []);
  assert.equal(manager.currentIndex, 0);
  assert.equal(manager.status, GameStatus.RUNNING);
  assert.equal(published.at(-1).message.checkpointId, 1);
  assert.equal(published.at(-1).message.type, "ACTIVATE");
});

test("fila recupera falha de início sem manter o jogo preso em inicialização", async () => {
  const { manager } = setup();
  const originalPublish = manager.publish;
  manager.publish = async () => { throw new Error("broker down"); };
  await assert.rejects(manager.start(), /broker down/);
  assert.equal(manager.status, GameStatus.IDLE);
  assert.equal(manager.transitioning, false);
  assert.equal(manager.startedAt, null);
  manager.publish = originalPublish;
  await manager.start();
  assert.equal(manager.status, GameStatus.RUNNING);
});

test("tentativa fora de hora não bloqueia a sequência quando a pista ativa", async () => {
  const { manager } = setup();
  const early = { gameId: "game-001", checkpointId: 2, deviceId: "cp-2", seq: 4 };
  await manager.start();
  assert.equal((await manager.handleCapture(early)).accepted, false);
  await manager.handleCapture({ gameId: "game-001", checkpointId: 1, deviceId: "cp-1", seq: 1 });
  assert.equal((await manager.handleCapture(early)).accepted, true);
});

test("resends ACTIVATE when the active checkpoint reports INACTIVE after a reboot", async () => {
  const { manager, published } = setup();
  await manager.start();
  const activates = () => published.filter(({ message }) => message.type === "ACTIVATE").length;
  const before = activates();

  // Pista que não é a ativa: nada é reenviado.
  await manager.updateDevice(2, { type: "HEARTBEAT", state: "INACTIVE" });
  await manager._operations;
  assert.equal(activates(), before);

  // Pista ativa já ACTIVE: nada é reenviado.
  await manager.updateDevice(1, { type: "HEARTBEAT", state: "ACTIVE" });
  await manager._operations;
  assert.equal(activates(), before);

  // Pista ativa INACTIVE: reenvia uma vez; o limite de 5 s evita repetição.
  await manager.updateDevice(1, { type: "HEARTBEAT", state: "INACTIVE" });
  await manager._operations;
  assert.equal(activates(), before + 1);
  assert.equal(published.at(-1).message.checkpointId, 1);
  await manager.updateDevice(1, { type: "HEARTBEAT", state: "INACTIVE" });
  await manager._operations;
  assert.equal(activates(), before + 1);
});

test("does not resend ACTIVATE when no game is running", async () => {
  const { manager, published } = setup();
  await manager.updateDevice(1, { type: "HEARTBEAT", state: "INACTIVE" });
  await manager._operations;
  assert.equal(published.length, 0);
});
