import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { requireAdminToken } from "../src/admin-auth.js";

test("administrative routes require a configured, matching token", async (t) => {
  const previous = process.env.ADMIN_TOKEN;
  t.after(() => {
    if (previous === undefined) delete process.env.ADMIN_TOKEN;
    else process.env.ADMIN_TOKEN = previous;
  });
  const app = express();
  app.post("/admin", requireAdminToken, (_, response) => response.sendStatus(204));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${server.address().port}/admin`;
  const post = (token) => fetch(url, { method: "POST", headers: token ? { "X-Admin-Token": token } : {} });

  delete process.env.ADMIN_TOKEN;
  assert.equal((await post()).status, 503);
  process.env.ADMIN_TOKEN = "local-test-secret";
  assert.equal((await post()).status, 401);
  assert.equal((await post("wrong-secret")).status, 401);
  assert.equal((await post("local-test-secret")).status, 204);
});
