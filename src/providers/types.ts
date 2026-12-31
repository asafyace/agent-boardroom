import type { Decision, FaultKind, Member, Scores } from "../engine/types.ts";

/** What the agent is being asked to do. Only the simulated provider reads this. */
export type Task =
  | { kind: "opening"; member: Member; decision: Decision }
  | { kind: "question"; to: Member; from: Member; decision: Decision; toScores: Scores; fromScores: Scores }
  | { kind: "rebuttal"; member: Member; from: Member; decision: Decision; scores: Scores; compromise: string }
  | { kind: "vote"; member: Member; decision: Decision; scores: Scores }
  | { kind: "verdict"; decision: Decision; winner: string; votes: { name: string; vote: string }[] };

export interface CompletionRequest {
  system: string;
  user: string;
  task: Task;
  seed: number;
  /** 1 for the first try, 2 for the retry. */
  attempt: number;
  fault?: FaultKind | undefined;
  signal: AbortSignal;
}

export interface Completion {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface Provider {
  /** Reported as gen_ai.provider.name. */
  name: string;
  model: string;
  complete(request: CompletionRequest): Promise<Completion>;
}

/** A failure with a short, stable name. The name becomes error.type in the telemetry. */
export class ProviderError extends Error {
  readonly type: string;
  constructor(type: string, message: string) {
    super(message);
    this.type = type;
  }
}
