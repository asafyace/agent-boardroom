import { z } from "zod";

export const PRIORITIES = ["reliability", "cost", "simplicity", "security", "speed"] as const;
export const FAULTS = ["slow", "bad_json", "verbose", "down"] as const;

const Priority = z.enum(PRIORITIES);
const text = (max: number) => z.string().trim().min(1).max(max);

export const MemberSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,23}$/, "Use lower case letters, digits and underscores"),
  name: text(24),
  role: text(48),
  priorities: z.array(Priority).min(1).max(2),
});

export const OptionSchema = z.object({
  id: z.string().regex(/^[A-F]$/),
  label: text(90),
  strengths: z.array(Priority).max(3).default([]),
  weaknesses: z.array(Priority).max(3).default([]),
});

const unique = (items: { id: string }[]) => new Set(items.map((i) => i.id)).size === items.length;

export const BoardSchema = z.object({
  members: z.array(MemberSchema).min(3).max(7).refine(unique, "Two members share an id"),
  decision: z.object({
    question: text(240),
    context: z.string().trim().max(1200).default(""),
    options: z.array(OptionSchema).min(2).max(4).refine(unique, "Two options share an id"),
  }),
});

export const RequestSchema = BoardSchema.extend({
  seed: z.number().int().min(0).max(2 ** 31).default(7),
  fault: z.object({ kind: z.enum(FAULTS), member: z.string() }).optional(),
});

export type Priority = z.infer<typeof Priority>;
export type Member = z.infer<typeof MemberSchema>;
export type Option = z.infer<typeof OptionSchema>;
export type Board = z.infer<typeof BoardSchema>;
export type Decision = Board["decision"];
export type DebateRequest = z.infer<typeof RequestSchema>;
export type FaultKind = (typeof FAULTS)[number];
export type Scores = Record<string, number>;

const score = z.number().min(0).max(10);

/** What an agent must return. Anything else counts as a failed attempt. */
export const OpeningSchema = z.object({ scores: z.record(z.string(), score), argument: text(900) });
export const RebuttalSchema = z.object({ scores: z.record(z.string(), score), answer: text(900) });
export const VoteSchema = z.object({ vote: z.string(), confidence: z.number().min(0).max(100), condition: text(400) });
export const QuestionSchema = z.object({ question: text(400) });
export const VerdictSchema = z.object({ summary: text(1200) });

export type Opening = z.infer<typeof OpeningSchema>;
export type Rebuttal = z.infer<typeof RebuttalSchema>;
export type Vote = z.infer<typeof VoteSchema>;

export interface FaultLine {
  a: string;
  b: string;
  gap: number;
}

export interface TallyRow {
  option: string;
  votes: number;
  weight: number;
}

export type Phase = "openings" | "cross_examination" | "vote" | "verdict";

/** Everything the page, the command line and the tests see of a debate. */
export type DebateEvent =
  | { type: "started"; id: string; traceId: string; board: Board; mode: string }
  | { type: "phase"; phase: Phase }
  | { type: "thinking"; member: string }
  | { type: "opening"; member: string; favorite: string; text: string }
  | { type: "question"; member: string; from: string; text: string }
  | { type: "rebuttal"; member: string; favorite: string; moved: boolean; text: string }
  | { type: "vote"; member: string; vote: string; confidence: number; text: string }
  | { type: "absent"; member: string; reason: string }
  | { type: "verdict"; winner: string; tally: TallyRow[]; text: string; absent: string[] }
  | { type: "failed"; reason: string }
  | { type: "span_started"; span: SpanView }
  | { type: "span_ended"; span: SpanView };

export interface SpanView {
  id: string;
  parent: string | null;
  name: string;
  kind: "workflow" | "phase" | "agent" | "call";
  member: string | null;
  /** Milliseconds since the debate started. */
  start: number;
  end: number | null;
  error: string | null;
  tokens: number;
  cost: number | null;
}
