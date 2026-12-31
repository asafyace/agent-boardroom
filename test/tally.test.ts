import assert from "node:assert/strict";
import { test } from "node:test";
import { faultLines, favorite, tally } from "../src/engine/tally.ts";
import type { Option, Scores, Vote } from "../src/engine/types.ts";

const options: Option[] = ["A", "B", "C"].map((id) => ({ id, label: id, strengths: [], weaknesses: [] }));
const scores = (A: number, B: number, C: number): Scores => ({ A, B, C });
const vote = (id: string, confidence: number): Vote => ({ vote: id, confidence, condition: "none" });

test("the favorite is the highest score, and a tie goes to the first option on the ballot", () => {
  assert.equal(favorite(scores(1, 9, 3), options), "B");
  assert.equal(favorite(scores(7, 7, 7), options), "A");
});

test("a confident minority can beat an unsure majority", () => {
  const votes = new Map([["m1", vote("A", 40)], ["m2", vote("A", 40)], ["m3", vote("B", 95)]]);
  const result = tally(votes, new Map(), options);
  assert.deepEqual(result[0], { option: "B", votes: 1, weight: 0.95 });
  assert.deepEqual(result.map((r) => r.option), ["B", "A", "C"]);
});

test("equal weight goes to the option with more votes, then to the better average score", () => {
  const byVotes = tally(new Map([["m1", vote("A", 80)], ["m2", vote("B", 40)], ["m3", vote("B", 40)]]), new Map(), options);
  assert.equal(byVotes[0]!.option, "B");
  const byScore = tally(new Map([["m1", vote("A", 60)], ["m2", vote("B", 60)]]), new Map([["m1", scores(6, 5, 0)], ["m2", scores(1, 9, 0)]]), options);
  assert.equal(byScore[0]!.option, "B");
});

test("fault lines pick the widest gaps and question nobody twice", () => {
  const positions = new Map([["m1", scores(10, 0, 0)], ["m2", scores(0, 0, 10)], ["m3", scores(8, 2, 0)], ["m4", scores(1, 9, 1)]]);
  const lines = faultLines(positions, options);
  assert.deepEqual(lines.map((l) => [l.a, l.b]), [["m1", "m2"], ["m3", "m4"]]);
});

test("members who agree are never set against each other", () => {
  assert.deepEqual(faultLines(new Map([["m1", scores(9, 1, 1)], ["m2", scores(6, 5, 5)]]), options), []);
});
