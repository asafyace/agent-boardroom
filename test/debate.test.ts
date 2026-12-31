import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { simulated } from "../src/providers/simulated.ts";
import type { Provider } from "../src/providers/types.ts";
import { board, debate, memoryTelemetry } from "./helpers.ts";

const memory = memoryTelemetry();
afterEach(() => memory.reset());

const script = (events: { type: string }[]) => events.filter((e) => !e.type.startsWith("span_") && e.type !== "started" && e.type !== "thinking");

describe("a healthy debate", () => {
  test("reaches a verdict with every member present", async () => {
    const { result, events } = await debate(memory);
    assert.equal(result.outcome, "decided");
    assert.equal(result.winner, "B");
    assert.deepEqual(result.absent, []);
    assert.equal(events.filter((e) => e.type === "vote").length, 5);
    assert.equal(events.at(-1)!.type, "span_ended");
  });

  test("gives the same debate for the same seed, whatever order the agents answer in", async () => {
    const shuffled: Provider = { ...simulated({ speed: 0 }), async complete(r) {
      await sleep(Math.random() * 12);
      return simulated({ speed: 0 }).complete(r);
    } };
    const sort = (events: object[]) => events.map((e) => JSON.stringify(e)).sort();
    const first = await debate(memory, { seed: 42 }, { provider: shuffled });
    const second = await debate(memory, { seed: 42 }, { provider: shuffled });
    assert.deepEqual(first.result.tally, second.result.tally);
    assert.deepEqual(sort(script(first.events)), sort(script(second.events)));
  });

  test("runs with a board that somebody else made up", async () => {
    const custom = {
      members: ["ana", "ben", "cleo"].map((id, i) => ({ id, name: id, role: "Volunteer", priorities: [["speed", "cost", "simplicity"][i]] })),
      decision: { question: "Where do we hold the summer party?", options: [{ id: "A", label: "The beach", strengths: ["cost"] }, { id: "B", label: "A restaurant", strengths: ["simplicity"], weaknesses: ["cost"] }] },
    };
    const { result } = await debate(memory, custom);
    assert.equal(result.outcome, "decided");
    assert.ok(["A", "B"].includes(result.winner!));
  });
});

describe("when an agent breaks", () => {
  test("bad JSON is retried and the debate is not marked as degraded", async () => {
    const { result, events } = await debate(memory, { fault: { kind: "bad_json", member: "lena" } });
    assert.equal(result.outcome, "decided");
    assert.equal(events.filter((e) => e.type === "absent").length, 0);
  });

  test("an agent that is down leaves, and the result says so", async () => {
    const { result, events } = await debate(memory, { fault: { kind: "down", member: "iris" } });
    assert.equal(result.outcome, "degraded");
    assert.deepEqual(result.absent, ["iris"]);
    assert.ok(events.some((e) => e.type === "absent" && e.reason === "503"));
    assert.equal(events.filter((e) => e.type === "vote").length, 4);
  });

  test("losing one agent can change the decision, which is why the absence is part of the result", async () => {
    const healthy = await debate(memory);
    const degraded = await debate(memory, { fault: { kind: "down", member: "iris" } });
    assert.equal(healthy.result.winner, "B");
    assert.equal(degraded.result.winner, "C");
  });

  test("the debate stops when half of the board is gone", async () => {
    const base = simulated({ speed: 0 });
    const broken: Provider = { ...base, complete: (r) => ("member" in r.task && r.task.member.id !== "maya" ? base.complete({ ...r, fault: "down" }) : base.complete(r)) };
    const { result, events } = await debate(memory, {}, { provider: broken });
    assert.equal(result.outcome, "failed");
    assert.equal(result.winner, null);
    assert.match((events.find((e) => e.type === "failed") as { reason: string }).reason, /Only 1 of 5 members/);
  });

  test("a model that never answers is cut off by the time limit", async () => {
    const base = simulated({ speed: 0 });
    const hanging: Provider = { ...base, complete: (r) => ("member" in r.task && r.task.member.id === "theo" ? sleep(60_000, undefined as never, { signal: r.signal }) : base.complete(r)) };
    const started = performance.now();
    const { result, events } = await debate(memory, {}, { provider: hanging, timeoutMs: 60 });
    assert.equal(result.outcome, "degraded");
    assert.ok(events.some((e) => e.type === "absent" && e.member === "theo" && e.reason === "timeout"));
    assert.ok(performance.now() - started < 3000);
  });

  test("a chair that is down costs the summary, not the decision", async () => {
    const base = simulated({ speed: 0 });
    const noChair: Provider = { ...base, complete: (r) => base.complete("member" in r.task ? r : { ...r, fault: "down" }) };
    const { result, events } = await debate(memory, {}, { provider: noChair });
    assert.equal(result.outcome, "decided");
    assert.match((events.find((e) => e.type === "verdict") as { text: string }).text, /could not write a summary/);
  });
});

describe("replies that can't be trusted", () => {
  const always = (text: string): Provider => {
    const base = simulated({ speed: 0 });
    return { ...base, complete: async (r) => ({ ...(await base.complete(r)), ...("member" in r.task && r.task.member.id === "omar" ? { text } : {}) }) };
  };
  for (const [name, text] of [
    ["a score for an option that is missing", '{"scores": {"A": 5}, "argument": "x"}'],
    ["a score out of range", '{"scores": {"A": 5, "B": 50, "C": 1}, "argument": "x"}'],
    ["no JSON at all", "I would rather not say."],
  ] as const) {
    test(`${name} is refused`, async () => {
      const { result } = await debate(memory, {}, { provider: always(text) });
      assert.deepEqual(result.absent, ["omar"]);
    });
  }

  test("a vote for an option that does not exist is refused", async () => {
    const base = simulated({ speed: 0 });
    const cheat: Provider = { ...base, complete: async (r) => ({ ...(await base.complete(r)), ...(r.task.kind === "vote" && r.task.member.id === "omar" ? { text: '{"vote": "Z", "confidence": 100, "condition": "x"}' } : {}) }) };
    const { result } = await debate(memory, {}, { provider: cheat });
    assert.deepEqual(result.absent, ["omar"]);
    assert.ok(result.tally.every((t) => board.decision.options.some((o: { id: string }) => o.id === t.option)));
  });
});
