import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import type { ReadableSpan } from "@opentelemetry/sdk-trace";
import { simulated } from "../src/providers/simulated.ts";
import type { Provider } from "../src/providers/types.ts";
import { board, debate, kind, memoryTelemetry } from "./helpers.ts";

const memory = memoryTelemetry();
afterEach(() => memory.reset());

const callsOf = (spans: ReadableSpan[], member: string) => spans.filter((s) => kind(s) === "call" && s.attributes["gen_ai.agent.id"] === member);

test("one debate is one trace, and every span has its parent", async () => {
  const { result } = await debate(memory);
  const spans = memory.spans();
  assert.deepEqual([...new Set(spans.map((s) => s.spanContext().traceId))], [result.traceId]);
  const byId = new Map(spans.map((s) => [s.spanContext().spanId, s]));
  const parentKind = (s: ReadableSpan) => (s.parentSpanContext ? kind(byId.get(s.parentSpanContext.spanId)!) : null);
  const expected: Record<string, string | null> = { workflow: null, phase: "workflow", agent: "phase", call: "agent" };
  for (const s of spans) assert.equal(parentKind(s), expected[kind(s) as string], s.name);
  assert.equal(spans.filter((s) => kind(s) === "phase").length, 4);
});

test("model calls use the OpenTelemetry names for generative AI", async () => {
  await debate(memory);
  const call = memory.spans().find((s) => kind(s) === "call")!;
  assert.equal(call.name, "chat simulated");
  assert.equal(call.kind, SpanKind.CLIENT);
  for (const key of ["gen_ai.operation.name", "gen_ai.provider.name", "gen_ai.request.model", "gen_ai.response.model", "gen_ai.usage.input_tokens", "gen_ai.usage.output_tokens"]) {
    assert.ok(call.attributes[key] !== undefined, key);
  }
  assert.ok(memory.spans().some((s) => s.name === "invoke_agent Maya"));
});

test("a retry that worked still shows the failed attempt and what it cost", async () => {
  await debate(memory, { fault: { kind: "bad_json", member: "lena" } });
  const spans = memory.spans();
  const failed = callsOf(spans, "lena").filter((s) => s.attributes["error.type"] === "invalid_json");
  assert.ok(failed.length >= 2);
  for (const s of failed) {
    assert.equal(s.status.code, SpanStatusCode.ERROR);
    assert.ok((s.attributes["boardroom.cost_usd"] as number) > 0);
  }
  const turns = spans.filter((s) => kind(s) === "agent" && s.attributes["gen_ai.agent.id"] === "lena");
  assert.ok(turns.every((s) => s.status.code !== SpanStatusCode.ERROR && s.attributes["boardroom.attempts"] === 2));
});

test("the trace says who was absent", async () => {
  await debate(memory, { fault: { kind: "down", member: "iris" } });
  const root = memory.spans().find((s) => kind(s) === "workflow")!;
  assert.equal(root.attributes["boardroom.outcome"], "degraded");
  assert.deepEqual(root.attributes["boardroom.absent"], ["iris"]);
  assert.equal(callsOf(memory.spans(), "iris").length, 2);
});

test("the cost of the debate is the sum of its calls, failed ones included", async () => {
  const { result } = await debate(memory, { fault: { kind: "bad_json", member: "lena" } });
  const sum = memory.spans().filter((s) => kind(s) === "call").reduce((n, s) => n + (s.attributes["boardroom.cost_usd"] as number), 0);
  assert.ok(Math.abs(result.cost! - sum) < 1e-9);
});

test("with no price there is no cost, instead of a wrong one", async () => {
  const { result } = await debate(memory, {}, { price: null });
  assert.equal(result.cost, null);
  assert.ok(memory.spans().every((s) => s.attributes["boardroom.cost_usd"] === undefined));
});

test("no prompt, reply or question is ever recorded", async () => {
  const secret = "ZEBRA";
  const base = simulated({ speed: 0 });
  const leaky: Provider = { ...base, complete: async (r) => ({ ...(await base.complete(r)), ...(r.task.kind === "vote" ? { text: `${secret} not json` } : {}) }) };
  const custom = structuredClone(board.decision);
  custom.question = `Should we buy ${secret}?`;
  custom.context = secret;
  await debate(memory, { decision: custom }, { provider: leaky });
  const dump = JSON.stringify(memory.spans().map((s) => [s.name, s.attributes, s.status, s.events]));
  assert.ok(!dump.includes(secret));
});

test("metrics count tokens, time and outcomes", async () => {
  await debate(memory, { fault: { kind: "down", member: "iris" } });
  const tokens = await memory.metric("gen_ai.client.token.usage");
  assert.deepEqual([...new Set(tokens!.dataPoints.map((p) => p.attributes["gen_ai.token.type"]))].sort(), ["input", "output"]);
  const duration = await memory.metric("gen_ai.client.operation.duration");
  assert.ok(duration!.dataPoints.some((p) => p.attributes["error.type"] === "503"));
  const turns = await memory.metric("boardroom.agent.turns");
  assert.ok(turns!.dataPoints.some((p) => p.attributes["boardroom.outcome"] === "failed" && p.attributes["gen_ai.agent.id"] === "iris"));
  const debates = await memory.metric("boardroom.debates");
  assert.ok(debates!.dataPoints.some((p) => p.attributes["boardroom.outcome"] === "degraded"));
});
