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
  assert.equal(published.at(-1).message.type, "CAPTURE_ACK");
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
