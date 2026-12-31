import { randomUUID } from "node:crypto";
import { metrics, type Span } from "@opentelemetry/api";
import type { Price } from "../config.ts";
import { ProviderError, type Provider } from "../providers/types.ts";
import type { LiveSpans } from "../telemetry/live.ts";
import { fail, Runner, tracer } from "./agent.ts";
import * as prompt from "./prompts.ts";
import { faultLines, favorite, tally } from "./tally.ts";
import {
  OpeningSchema, QuestionSchema, RebuttalSchema, VerdictSchema, VoteSchema,
  type DebateEvent, type DebateRequest, type Member, type Phase, type Scores, type TallyRow, type Vote,
} from "./types.ts";

export interface DebateOptions {
  provider: Provider;
  price: Price | null;
  live: LiveSpans;
  emit: (event: DebateEvent) => void;
  timeoutMs?: number;
}

export interface DebateResult {
  id: string;
  traceId: string;
  outcome: "decided" | "degraded" | "failed";
  winner: string | null;
  tally: TallyRow[];
  absent: string[];
  cost: number | null;
}

const CHAIR = { id: "chair", name: "Chair" };

const debates = () => metrics.getMeter("agent-boardroom", "0.1.0").createCounter("boardroom.debates", { unit: "{debate}", description: "Finished debates, by outcome" });

/** Called once at startup, so the first degraded debate shows up as a change from zero. */
export function expectDebates(): void {
  for (const outcome of ["decided", "degraded", "failed"]) debates().add(0, { "boardroom.outcome": outcome });
}

/**
 * One debate is one trace: openings, cross examination, vote, verdict.
 *
 * An agent that fails twice leaves the board and the debate goes on without it, as
 * long as more than half of the members remain. The result then says who was absent.
 */
export async function runDebate(request: DebateRequest, options: DebateOptions): Promise<DebateResult> {
  const { decision, members } = request;
  const id = randomUUID();
  const runner = new Runner({
    provider: options.provider,
    price: options.price,
    seed: request.seed,
    timeoutMs: options.timeoutMs ?? 20_000,
    fault: request.fault,
  });
  runner.expect([...members.map((m) => m.id), CHAIR.id]);
  const quorum = Math.floor(members.length / 2) + 1;
  const optionIds = new Set(decision.options.map((o) => o.id));
  const complete = (value: { scores: Scores }) => decision.options.every((o) => o.id in value.scores);

  const board = new Map(members.map((m) => [m.id, m]));
  const positions = new Map<string, Scores>();
  const lastWords = new Map<string, string>();
  const votes = new Map<string, Vote>();
  const transcript: string[] = [];
  const absent: string[] = [];
  const say = (m: Member, text: string) => {
    lastWords.set(m.id, text);
    transcript.push(`${m.name} (${m.role}): ${text}`);
  };
  /** Agents answer in any order. Sorting by seat keeps the same seed giving the same debate. */
  const bySeat = <T>(map: Map<string, T>) => {
    const entries = members.filter((m) => map.has(m.id)).map((m) => [m.id, map.get(m.id)!] as const);
    map.clear();
    for (const [key, value] of entries) map.set(key, value);
  };

  const attributes = {
    "boardroom.span": "workflow",
    "boardroom.debate_id": id,
    "boardroom.members": members.length,
    "boardroom.fault": request.fault?.kind ?? "none",
    "gen_ai.operation.name": "invoke_workflow",
    "gen_ai.workflow.name": "boardroom",
  };

  return tracer().startActiveSpan("invoke_workflow boardroom", { attributes, root: true }, async (root) => {
    const traceId = root.spanContext().traceId;
    const { emit } = options;
    emit({ type: "started", id, traceId, board: { decision, members }, mode: options.provider.name });
    const stop = options.live.watch(root, emit);

    const phase = <T>(name: Phase, work: () => Promise<T>): Promise<T> => {
      emit({ type: "phase", phase: name });
      return tracer().startActiveSpan(name.replace("_", " "), { attributes: { "boardroom.span": "phase", "boardroom.phase": name } }, async (span: Span) => {
        try {
          return await work();
        } catch (error) {
          fail(span, error);
          throw error;
        } finally {
          span.end();
        }
      });
    };

    /** Takes a turn. A member whose turn fails for good is removed, and the debate stops only if too few are left. */
    const turn = async (m: Member, work: () => Promise<void>): Promise<void> => {
      emit({ type: "thinking", member: m.id });
      try {
        await work();
      } catch (error) {
        const reason = error instanceof ProviderError ? error.type : "internal_error";
        board.delete(m.id);
        positions.delete(m.id);
        absent.push(m.id);
        emit({ type: "absent", member: m.id, reason });
      }
    };
    const checkQuorum = () => {
      if (board.size < quorum) throw new ProviderError("no_quorum", `Only ${board.size} of ${members.length} members are left, and ${quorum} are needed`);
    };

    const system = (m: Member) => prompt.memberSystem(m, decision);
    const result: DebateResult = { id, traceId, outcome: "failed", winner: null, tally: [], absent, cost: null };

    try {
      await phase("openings", async () => {
        const openings = new Map<string, string>();
        await Promise.all(members.map((m) => turn(m, async () => {
          const opening = await runner.run({
            agent: m, phase: "openings", system: system(m), user: prompt.openingPrompt(decision),
            task: { kind: "opening", member: m, decision }, schema: OpeningSchema, valid: complete,
          });
          positions.set(m.id, opening.scores);
          openings.set(m.id, opening.argument);
          emit({ type: "opening", member: m.id, favorite: favorite(opening.scores, decision.options), text: opening.argument });
        })));
        checkQuorum();
        bySeat(positions);
        for (const m of members) if (openings.has(m.id)) say(m, openings.get(m.id)!);
      });

      await phase("cross_examination", async () => {
        const compromise = decision.options.reduce((best, o) => (total(positions, o.id) > total(positions, best.id) ? o : best)).id;
        for (const line of faultLines(positions, decision.options)) {
          for (const [toId, fromId] of [[line.a, line.b], [line.b, line.a]] as const) {
            const to = board.get(toId);
            const from = board.get(fromId);
            if (!to || !from) continue;
            const question = await ask(to, from);
            emit({ type: "question", member: to.id, from: from.id, text: question });
            await turn(to, async () => {
              const scores = positions.get(to.id)!;
              const before = favorite(scores, decision.options);
              const reply = await runner.run({
                agent: to, phase: "cross_examination", system: system(to),
                user: prompt.rebuttalPrompt(decision, scores, from, lastWords.get(from.id)!, question),
                task: { kind: "rebuttal", member: to, from, decision, scores, compromise }, schema: RebuttalSchema, valid: complete,
              });
              positions.set(to.id, reply.scores);
              say(to, reply.answer);
              const after = favorite(reply.scores, decision.options);
              emit({ type: "rebuttal", member: to.id, favorite: after, moved: after !== before, text: reply.answer });
            });
          }
        }
        checkQuorum();
      });

      await phase("vote", async () => {
        await Promise.all([...board.values()].map((m) => turn(m, async () => {
          const scores = positions.get(m.id)!;
          const vote = await runner.run({
            agent: m, phase: "vote", system: system(m), user: prompt.votePrompt(scores, transcript.join("\n")),
            task: { kind: "vote", member: m, decision, scores }, schema: VoteSchema, valid: (v) => optionIds.has(v.vote),
          });
          votes.set(m.id, vote);
          emit({ type: "vote", member: m.id, vote: vote.vote, confidence: vote.confidence, text: vote.condition });
        })));
        checkQuorum();
        bySeat(votes);
      });

      // The count decides. The chair only explains it, so no model can change the result.
      result.tally = tally(votes, positions, decision.options);
      result.winner = result.tally[0]!.option;
      result.outcome = absent.length ? "degraded" : "decided";

      const text = await phase("verdict", () => explain(result.winner!));
      emit({ type: "verdict", winner: result.winner, tally: result.tally, text, absent });
    } catch (error) {
      result.outcome = "failed";
      result.winner = null;
      fail(root, error);
      emit({ type: "failed", reason: error instanceof ProviderError ? error.message : "Unexpected error" });
      if (!(error instanceof ProviderError)) console.error(error);
    } finally {
      result.cost = runner.cost;
      root.setAttributes({ "boardroom.outcome": result.outcome, "boardroom.absent": absent });
      if (result.winner) root.setAttribute("boardroom.winner", result.winner);
      if (runner.cost !== null) root.setAttribute("boardroom.cost_usd", runner.cost);
      debates().add(1, { "boardroom.outcome": result.outcome });
      root.end();
      stop();
    }
    return result;
  });

  /** The chair has a plain question ready, so a failed chair call never costs a member their turn. */
  async function ask(to: Member, from: Member): Promise<string> {
    try {
      const reply = await runner.run({
        agent: CHAIR, phase: "cross_examination", system: prompt.chairSystem(decision),
        user: prompt.questionPrompt(to, from, lastWords.get(to.id)!, lastWords.get(from.id)!),
        task: { kind: "question", to, from, decision, toScores: positions.get(to.id)!, fromScores: positions.get(from.id)! }, schema: QuestionSchema,
      });
      return reply.question;
    } catch {
      return `${to.name}, what is your answer to ${from.name}?`;
    }
  }

  async function explain(winner: string): Promise<string> {
    const cast = [...votes].map(([memberId, v]) => ({ name: members.find((m) => m.id === memberId)!.name, vote: v.vote }));
    try {
      const reply = await runner.run({
        agent: CHAIR, phase: "verdict", system: prompt.chairSystem(decision),
        user: prompt.verdictPrompt(transcript.join("\n"), `${winner} won. Votes: ${cast.map((c) => `${c.name} ${c.vote}`).join(", ")}.`),
        task: { kind: "verdict", decision, winner, votes: cast }, schema: VerdictSchema,
      });
      return reply.summary;
    } catch {
      return `The board chose ${winner}. The chair could not write a summary.`;
    }
  }
}

const total = (positions: Map<string, Scores>, option: string) => [...positions.values()].reduce((sum, s) => sum + (s[option] ?? 0), 0);
