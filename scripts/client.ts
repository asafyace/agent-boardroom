import { setTimeout as sleep } from "node:timers/promises";
import type { DebateEvent } from "../src/engine/types.ts";

export interface Summary {
  traceId: string;
  winner: string | null;
  outcome: "decided" | "degraded" | "failed";
  absent: string[];
}

/** Starts one debate over HTTP, the way the page does, and waits for its end. */
export async function startDebate(app: string, body: object): Promise<Summary> {
  const post = () => fetch(`${app}/api/debates`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  let response = await post();
  for (let wait = 500; response.status === 429 && wait < 20_000; wait *= 2) {
    await sleep(wait);
    response = await post();
  }
  if (!response.ok) throw new Error(`The app answered ${response.status}: ${await response.text()}`);
  const events = (await response.text()).trim().split("\n").map((line) => JSON.parse(line) as DebateEvent);
  const started = events.find((e) => e.type === "started");
  const verdict = events.find((e) => e.type === "verdict");
  if (!started) throw new Error("The debate never started");
  if (!verdict) return { traceId: started.traceId, winner: null, outcome: "failed", absent: [] };
  return { traceId: started.traceId, winner: verdict.winner, outcome: verdict.absent.length ? "degraded" : "decided", absent: verdict.absent };
}

export async function defaultBoard(app: string): Promise<{ members: { id: string }[]; decision: object }> {
  return (await (await fetch(`${app}/api/config`)).json() as { board: { members: { id: string }[]; decision: object } }).board;
}
