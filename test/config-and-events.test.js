import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readRuntimeConfig } from "../src/config/runtime.js";
import { EventStore } from "../src/persistence/event-store.js";

test("configuração falha cedo para valores incompatíveis e aceita ambiente Render", () => {
  const valid = readRuntimeConfig({ PORT: "10000", MQTT_URL: "mqtts://example.test:8883", TRUST_PROXY: "1" });
  assert.equal(valid.port, 10000);
  assert.equal(valid.trustProxy, 1);
  assert.equal(valid.commandTimeoutMs, 10000);
  for (const env of [{ PORT: "invalid" }, { GAME_ID: "game/#" }, { MQTT_COMMAND_TIMEOUT_MS: "0" },
    { TRUST_PROXY: "true" }, { MQTT_URL: "https://example.test" }, { FINAL_STAGE_ENABLED: "yes" }]) {
    assert.throws(() => readRuntimeConfig(env));
  }
});

test("eventos simultâneos geram apenas um cabeçalho e mantêm a ordem no CSV", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "caca-ouro-events-"));
  try {
    const store = new EventStore(path.join(directory, "events.csv"));
    await Promise.all(Array.from({ length: 12 }, (_, seq) => store.record({ event: "HEARTBEAT", seq })));
    const lines = (await readFile(store.file, "utf8")).trim().split("\n");
    assert.equal(lines.length, 13);
    assert.equal(lines.filter((line) => line.startsWith("timestampServer,")).length, 1);
    for (let seq = 0; seq < 12; seq++) assert.equal(lines[seq + 1].split(",")[5], `"${seq}"`);
  } finally {
    await unlink(path.join(directory, "events.csv")).catch((error) => { if (error.code !== "ENOENT") throw error; });
    await rmdir(directory);
  }
});
