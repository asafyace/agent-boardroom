import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { DebateEvent } from "../src/engine/types.ts";
import { simulated } from "../src/providers/simulated.ts";
import { createApp } from "../src/server.ts";
import { apply, emptyView, totals } from "../web/state.js";
import { board, memoryTelemetry, PRICE } from "./helpers.ts";

const { telemetry } = memoryTelemetry();
const app = createApp({ provider: simulated({ speed: 60 }), price: PRICE, telemetry, maxRunning: 2 });
let url = "";
before(async () => {
  await new Promise<void>((done) => app.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
});
after(() => app.close());

const post = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  fetch(`${url}/api/debates`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });

test("serves the page and its files, and nothing else", async () => {
  for (const path of ["/", "/app.js", "/scene.js", "/state.js", "/style.css"]) assert.equal((await fetch(url + path)).status, 200, path);
  for (const path of ["/../package.json", "/%2e%2e/package.json", "/src/server.ts", "/.env"]) assert.equal((await fetch(url + path)).status, 404, path);
  assert.equal(await (await fetch(`${url}/healthz`)).text(), '{"status":"ok"}');
});

test("streams a debate that the page can rebuild", async () => {
  const response = await post({ ...board, seed: 7 });
  assert.equal(response.status, 200);
  const events = (await response.text()).trim().split("\n").map((l) => JSON.parse(l) as DebateEvent);
  const view = events.reduce(apply, emptyView(board));
  assert.equal(view.status, "done");
  assert.equal(view.winner, "B");
  assert.match(view.traceId!, /^[0-9a-f]{32}$/);
  assert.ok([...view.spans.values()].every((s) => s.end !== null && s.end >= s.start));
  const rows = totals(view);
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.turns >= 2 && r.tokens > 0 && r.cost! > 0));
});

test("explains what is wrong with a board", async () => {
  const twice = structuredClone(board);
  twice.members[1].id = twice.members[0].id;
  const response = await post(twice);
  assert.equal(response.status, 400);
  assert.match((await response.json() as { error: string }).error, /Two members share an id/);
});

test("refuses broken, oversized and cross site requests", async () => {
  assert.equal((await post("{oops")).status, 400);
  assert.equal((await post(JSON.stringify({ pad: "x".repeat(70_000) }))).status, 413);
  assert.equal((await post(board, { "content-type": "text/plain" })).status, 415);
  assert.equal((await fetch(`${url}/api/debates`, { method: "DELETE" })).status, 405);
});

test("limits how many debates run at once, and recovers", async () => {
  const slow = { ...board, fault: { kind: "slow", member: "maya" } };
  const running = [await post(slow), await post(slow)];
  assert.equal((await post(slow)).status, 429);
  await Promise.all(running.map((r) => r.text()));
  const next = await post(board);
  assert.equal(next.status, 200);
  await next.text();
});

test("two debates at once never mix their spans", async () => {
  const [a, b] = await Promise.all([post({ ...board, seed: 1 }), post({ ...board, seed: 2 })].map(async (r) => (await r).text()));
  const ids = (text: string) => new Set(text.trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "span_ended").map((e) => e.span.id as string));
  const other = ids(b!);
  assert.ok([...ids(a!)].every((id) => !other.has(id)));
});
