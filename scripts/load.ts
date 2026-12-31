/** Runs many debates, some with a broken agent, so the dashboard has something to show. */
import { parseArgs } from "node:util";
import { FAULTS } from "../src/engine/types.ts";
import { defaultBoard, startDebate } from "./client.ts";

const { values } = parseArgs({
  options: {
    app: { type: "string", default: "http://localhost:8080" },
    debates: { type: "string", default: "20" },
    /** Share of debates with a broken agent, from 0 to 1. */
    broken: { type: "string", default: "0.3" },
    parallel: { type: "string", default: "3" },
  },
});

const board = await defaultBoard(values.app);
const count = Number(values.debates);
const every = Number(values.broken) > 0 ? Math.round(1 / Number(values.broken)) : Infinity;
const results: Record<string, number> = {};
let next = 0;

async function worker() {
  while (next < count) {
    const n = next++;
    const broken = (n + 1) % every === 0;
    const fault = broken ? { kind: FAULTS[Math.floor(n / every) % FAULTS.length], member: board.members[Math.floor(n / every) % board.members.length]!.id } : undefined;
    const done = await startDebate(values.app, { ...board, seed: n + 1, fault });
    const label = `${done.outcome}, chose ${done.winner ?? "nothing"}`;
    results[label] = (results[label] ?? 0) + 1;
    console.log(`${String(n + 1).padStart(3)}  ${label.padEnd(20)} ${fault ? `${fault.member} ${fault.kind}` : ""}`);
  }
}

await Promise.all(Array.from({ length: Number(values.parallel) }, worker));
console.log(results);
