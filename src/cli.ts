import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { priceFrom, providerFrom } from "./config.ts";
import { runDebate } from "./engine/debate.ts";
import { FAULTS, RequestSchema, type DebateEvent } from "./engine/types.ts";
import { startTelemetry } from "./telemetry/setup.ts";

const { values } = parseArgs({
  options: {
    board: { type: "string", default: new URL("../boards/platform.json", import.meta.url).pathname },
    seed: { type: "string", default: "7" },
    fault: { type: "string" },
    member: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(`Run one debate in the terminal.

  npm run debate -- [--board FILE] [--seed NUMBER] [--fault KIND --member ID]

Faults: ${FAULTS.join(", ")}`);
  process.exit(0);
}

const board = JSON.parse(await readFile(values.board, "utf8"));
const request = RequestSchema.parse({
  ...board,
  seed: Number(values.seed),
  ...(values.fault ? { fault: { kind: values.fault, member: values.member ?? board.members[0].id } } : {}),
});
const names = new Map<string, string>(request.members.map((m) => [m.id, m.name]));

function print(e: DebateEvent): void {
  const who = "member" in e ? (names.get(e.member) ?? "Chair") : "";
  switch (e.type) {
    case "started": return console.log(`${e.board.decision.question}\n${e.board.decision.options.map((o) => `  ${o.id}. ${o.label}`).join("\n")}`);
    case "phase": return console.log(`\n${e.phase.replace("_", " ").toUpperCase()}`);
    case "opening": case "rebuttal": return console.log(`  ${who}: ${e.text}`);
    case "question": return console.log(`  Chair: ${e.text}`);
    case "vote": return console.log(`  ${who} votes ${e.vote} (${e.confidence}%). ${e.text}`);
    case "absent": return console.log(`  ${who} left the board: ${e.reason}`);
    case "verdict": return console.log(`  ${e.text}`);
    case "failed": return console.log(`\nThe debate stopped. ${e.reason}`);
  }
}

const provider = providerFrom(process.env);
const telemetry = startTelemetry();
const result = await runDebate(request, { provider, price: priceFrom(process.env, provider), live: telemetry.live, emit: print });
await telemetry.shutdown();
console.log(`\n${result.outcome}, trace ${result.traceId}${result.cost === null ? "" : `, ${provider.name === "simulated" ? "simulated " : ""}cost $${result.cost.toFixed(4)}`}`);
process.exitCode = result.outcome === "failed" ? 1 : 0;
