import { metrics, SpanKind, SpanStatusCode, trace, type Counter, type Histogram, type Span } from "@opentelemetry/api";
import type { z } from "zod";
import type { Price } from "../config.ts";
import { ProviderError, type Provider, type Task } from "../providers/types.ts";
import type { FaultKind, Phase } from "./types.ts";

export const tracer = () => trace.getTracer("agent-boardroom", "0.1.0");

interface Instruments {
  tokens: Histogram;
  duration: Histogram;
  cost: Counter;
  turns: Counter;
}

function instruments(): Instruments {
  const meter = metrics.getMeter("agent-boardroom", "0.1.0");
  return {
    tokens: meter.createHistogram("gen_ai.client.token.usage", { unit: "{token}", description: "Tokens used by each model call" }),
    duration: meter.createHistogram("gen_ai.client.operation.duration", { unit: "s", description: "Time taken by each model call" }),
    cost: meter.createCounter("boardroom.cost", { unit: "USD", description: "Money spent on model calls, failed ones included" }),
    turns: meter.createCounter("boardroom.agent.turns", { unit: "{turn}", description: "Turns taken by agents, by outcome: ok, retried or failed" }),
  };
}

export interface AgentCall<T> {
  agent: { id: string; name: string };
  phase: Phase;
  system: string;
  user: string;
  task: Task;
  schema: z.ZodType<T>;
  /** A last check that a schema can't express, such as a vote for an option that exists. */
  valid?: (value: T) => boolean;
}

export interface RunnerOptions {
  provider: Provider;
  price: Price | null;
  seed: number;
  timeoutMs: number;
  fault?: { kind: FaultKind; member: string } | undefined;
}

export const MAX_ATTEMPTS = 2;

/** Models like to wrap JSON in a sentence or a code fence, so take what is between the outer braces. */
export function parseReply<T>(text: string, schema: z.ZodType<T>, valid?: (value: T) => boolean): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    throw new ProviderError("invalid_json", "The reply was not valid JSON");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success || (valid && !valid(parsed.data))) throw new ProviderError("invalid_reply", "The reply did not have the expected shape");
  return parsed.data;
}

/**
 * Runs one turn of one agent: up to two attempts, each with its own time limit.
 *
 * One span covers the turn and one more covers each attempt, so a retry that worked
 * still shows what it cost. Prompts and replies are not recorded, because they may
 * hold private data.
 */
export class Runner {
  readonly #options: RunnerOptions;
  readonly #m = instruments();
  cost: number | null;

  constructor(options: RunnerOptions) {
    this.#options = options;
    this.cost = options.price ? 0 : null;
  }

  /** Counters start at zero, because a counter whose first value is 1 hides its first failure from rate(). */
  expect(agentIds: string[]): void {
    for (const id of agentIds) for (const outcome of ["ok", "retried", "failed"]) this.#m.turns.add(0, { "gen_ai.agent.id": id, "boardroom.outcome": outcome });
  }

  run<T>(call: AgentCall<T>): Promise<T> {
    const attributes = {
      "boardroom.span": "agent",
      "boardroom.phase": call.phase,
      "gen_ai.operation.name": "invoke_agent",
      "gen_ai.agent.id": call.agent.id,
      "gen_ai.agent.name": call.agent.name,
    };
    return tracer().startActiveSpan(`invoke_agent ${call.agent.name}`, { attributes }, async (span) => {
      const outcome = (value: string) => this.#m.turns.add(1, { "gen_ai.agent.id": call.agent.id, "boardroom.outcome": value });
      try {
        for (let attempt = 1; ; attempt++) {
          try {
            const value = await this.#attempt(call, attempt);
            span.setAttribute("boardroom.attempts", attempt);
            outcome(attempt === 1 ? "ok" : "retried");
            return value;
          } catch (error) {
            if (attempt >= MAX_ATTEMPTS) {
              span.setAttribute("boardroom.attempts", attempt);
              throw error;
            }
          }
        }
      } catch (error) {
        fail(span, error);
        outcome("failed");
        throw error;
      } finally {
        span.end();
      }
    });
  }

  #attempt<T>(call: AgentCall<T>, attempt: number): Promise<T> {
    const { provider, price, seed, timeoutMs, fault } = this.#options;
    const base = { "gen_ai.operation.name": "chat", "gen_ai.provider.name": provider.name, "gen_ai.request.model": provider.model };
    const attributes = { ...base, "boardroom.span": "call", "boardroom.attempt": attempt, "gen_ai.agent.id": call.agent.id };
    return tracer().startActiveSpan(`chat ${provider.model}`, { kind: SpanKind.CLIENT, attributes }, async (span) => {
      const started = performance.now();
      const labels: Record<string, string> = { ...base, "gen_ai.agent.id": call.agent.id };
      const signal = AbortSignal.timeout(timeoutMs);
      try {
        const done = await provider.complete({
          system: call.system,
          user: call.user,
          task: call.task,
          seed,
          attempt,
          fault: fault?.member === call.agent.id ? fault.kind : undefined,
          signal,
        });
        // Counted before the reply is checked: a reply we can't use still costs money.
        span.setAttributes({
          "gen_ai.response.model": done.model,
          "gen_ai.usage.input_tokens": done.inputTokens,
          "gen_ai.usage.output_tokens": done.outputTokens,
        });
        this.#m.tokens.record(done.inputTokens, { ...labels, "gen_ai.token.type": "input" });
        this.#m.tokens.record(done.outputTokens, { ...labels, "gen_ai.token.type": "output" });
        if (price) {
          const cost = (done.inputTokens * price.input + done.outputTokens * price.output) / 1e6;
          span.setAttribute("boardroom.cost_usd", cost);
          this.#m.cost.add(cost, { "gen_ai.agent.id": call.agent.id, "gen_ai.request.model": provider.model });
          this.cost = (this.cost ?? 0) + cost;
        }
        return parseReply(done.text, call.schema, call.valid);
      } catch (error) {
        const failure = signal.aborted ? new ProviderError("timeout", `No reply within ${timeoutMs} ms`) : error;
        labels["error.type"] = fail(span, failure);
        throw failure;
      } finally {
        this.#m.duration.record((performance.now() - started) / 1000, labels);
        span.end();
      }
    });
  }
}

/** Marks a span as failed and returns the short name of the failure. */
export function fail(span: Span, error: unknown): string {
  const type = error instanceof ProviderError ? error.type : "internal_error";
  span.setAttribute("error.type", type);
  span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof ProviderError ? error.message : "Unexpected error" });
  return type;
}
