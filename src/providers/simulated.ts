import { setTimeout as sleep } from "node:timers/promises";
import { favorite } from "../engine/tally.ts";
import type { Decision, Member, Option, Priority, Scores } from "../engine/types.ts";
import { ProviderError, type Completion, type CompletionRequest, type Provider, type Task } from "./types.ts";

/**
 * Stands in for a model, so the whole system runs with no account and no key.
 * Replies come from rules: a member likes options that are strong on what they
 * care about. The same seed always gives the same debate. Timings, token counts
 * and prices are invented and only good for showing how the telemetry behaves.
 */

const REASON: Record<Priority, { good: string; bad: string; ask: string }> = {
  reliability: { good: "it gives us the evidence we need when something breaks", bad: "we would be blind in the next incident", ask: "what will you look at in the next incident" },
  cost: { good: "the money is easier to defend", bad: "nobody has shown me how we pay for it", ask: "who pays for this when traffic doubles" },
  simplicity: { good: "the team can run it on a bad day", bad: "one more moving part is one more thing to page us", ask: "who will maintain this in a year" },
  security: { good: "an investigation will not hit a gap", bad: "an attacker only needs to be in the part we threw away", ask: "how will you investigate a breach with half the records" },
  speed: { good: "we can have it this month", bad: "it will take a quarter we do not have", ask: "what do we do while we wait for it" },
};

/** A small seeded generator, so runs can be repeated exactly. */
function random(seed: number, key: string): number {
  let h = 2166136261 ^ seed;
  for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

const clamp = (n: number) => Math.round(Math.min(10, Math.max(0, n)) * 10) / 10;

export function simulatedScores(m: Member, d: Decision, seed: number): Scores {
  const scores: Scores = {};
  for (const o of d.options) {
    let s = 5 + (random(seed, m.id + o.id) - 0.5);
    m.priorities.forEach((p, i) => {
      const weight = i === 0 ? 3.2 : 1.6;
      if (o.strengths.includes(p)) s += weight;
      if (o.weaknesses.includes(p)) s -= weight;
    });
    scores[o.id] = clamp(s);
  }
  return scores;
}

const find = (d: Decision, id: string) => d.options.find((o) => o.id === id) as Option;
const shared = (m: Member, traits: Priority[]) => m.priorities.find((p) => traits.includes(p));

function reply(task: Task, seed: number): object {
  const d = task.decision;
  switch (task.kind) {
    case "opening": {
      const scores = simulatedScores(task.member, d, seed);
      const top = find(d, favorite(scores, d.options));
      const worst = d.options.reduce((low, o) => (scores[o.id]! < scores[low.id]! ? o : low));
      const good = REASON[shared(task.member, top.strengths) ?? task.member.priorities[0]!].good;
      const bad = REASON[shared(task.member, worst.weaknesses) ?? task.member.priorities[0]!].bad;
      return { scores, argument: `I back ${top.id}, because ${good}. With ${worst.id}, ${bad}.` };
    }
    case "question": {
      const mine = find(d, favorite(task.toScores, d.options));
      const trait = shared(task.from, mine.weaknesses) ?? task.from.priorities[0]!;
      return { question: `${task.to.name}, you back ${mine.id}. ${task.from.name} wants to know: ${REASON[trait].ask}?` };
    }
    case "rebuttal": {
      const own = favorite(task.scores, d.options);
      const weak = shared(task.from, find(d, own).weaknesses);
      if (own === task.compromise || !weak) return { scores: task.scores, answer: `I heard ${task.from.name}, and I still think ${own} is right for us.` };
      const scores = { ...task.scores };
      scores[own] = clamp(scores[own]! - 1.2);
      scores[task.compromise] = clamp(scores[task.compromise]! + 2.8);
      const next = favorite(scores, d.options);
      return {
        scores,
        answer: next === own
          ? `That is a fair point about ${weak}. It lowers my score, but I stay with ${own}.`
          : `${task.from.name} is right about ${weak}. ${next} gives me most of what I need, so I am moving.`,
      };
    }
    case "vote": {
      const vote = favorite(task.scores, d.options);
      const sorted = Object.values(task.scores).sort((a, b) => b - a);
      const confidence = Math.round(Math.min(95, 55 + (sorted[0]! - sorted[1]!) * 12));
      const worry = shared(task.member, find(d, vote).weaknesses) ?? task.member.priorities[0]!;
      return { vote, confidence, condition: `We review ${worry} after 30 days, with a named owner.` };
    }
    case "verdict": {
      const against = task.votes.filter((v) => v.vote !== task.winner);
      const dissent = against.length ? `${against.map((v) => `${v.name} held out for ${v.vote}`).join(", ")}.` : "Nobody dissented.";
      return { summary: `The board chose ${task.winner}: ${find(d, task.winner).label}. ${dissent} Each vote came with a condition, and those conditions are the plan for the first month.` };
    }
  }
}

const tokens = (text: string) => Math.ceil(text.length / 4);

export function simulated(options: { speed?: number } = {}): Provider {
  const speed = options.speed ?? 1;
  return {
    name: "simulated",
    model: "simulated",
    async complete(r: CompletionRequest): Promise<Completion> {
      let text = JSON.stringify(reply(r.task, r.seed));
      const who = "member" in r.task ? r.task.member.id : "chair";
      let ms = 350 + tokens(text) * 9 + random(r.seed, who + r.task.kind + r.attempt) * 450;
      if (r.fault === "slow") ms += 4000;
      if (r.fault === "verbose") {
        text = text.slice(0, -1) + `, "thinking": "${"Let me consider this from another angle. ".repeat(160)}"}`;
        ms += 2200;
      }
      if (speed > 0) await sleep(ms / speed, undefined, { signal: r.signal });
      if (r.fault === "down") throw new ProviderError("503", "The model service is unavailable");
      if (r.fault === "bad_json" && r.attempt === 1) text = `Sure! Here is my answer: ${text.slice(0, -14)}`;
      return { text, model: "simulated", inputTokens: tokens(r.system + r.user), outputTokens: tokens(text) };
    },
  };
}
