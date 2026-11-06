import { appendFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";

const fields = ["timestampServer", "gameId", "deviceId", "checkpointId", "event", "seq", "accepted", "reason", "tDeviceMs", "latencyMs"];

function csv(value) {
  const string = value === undefined || value === null ? "" : String(value);
  return `"${string.replaceAll('"', '""')}"`;
}

export class EventStore {
  constructor(file = path.resolve("data/events.csv")) {
    this.file = file;
    this.initialized = false;
    this.pending = Promise.resolve();
  }

  record(event) {
    const operation = this.pending.then(() => this._record(event));
    this.pending = operation.catch(() => {});
    return operation;
  }

  async _record(event) {
    await mkdir(path.dirname(this.file), { recursive: true });
    let header = "";
    if (!this.initialized) {
      try {
        if ((await stat(this.file)).size === 0) header = `${fields.join(",")}\n`;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
        header = `${fields.join(",")}\n`;
      }
    }
    await appendFile(this.file, `${header}${fields.map((field) => csv(event[field])).join(",")}\n`, "utf8");
    this.initialized = true;
  }
}
