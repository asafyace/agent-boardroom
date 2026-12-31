/**
 * Asks which single absence changes the decision: the same debates again and again,
 * each time with a different member down. Simulated mode only, so it takes seconds.
 */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { runDebate } from "../src/engine/debate.ts";
import { RequestSchema } from "../src/engine/types.ts";
import { simulated } from "../src/providers/simulated.ts";
import { startTelemetry } from "../src/telemetry/setup.ts";

const { values } = parseArgs({ options: { seeds: { type: "string", default: "200" } } });
const board = JSON.parse(await readFile(new URL("../boards/platform.json", import.meta.url), "utf8"));
const { live } = startTelemetry();
const provider = simulated({ speed: 0 });
const seeds = Array.from({ length: Number(values.seeds) }, (_, i) => i + 1);

async function winners(down?: string): Promise<(string | null)[]> {
  const out = [];
  for (const seed of seeds) {
    const request = RequestSchema.parse({ ...board, seed, fault: down ? { kind: "down", member: down } : undefined });
    out.push((await runDebate(request, { provider, price: null, live, emit: () => {} })).winner);
  }
  return out;
}

const count = (list: (string | null)[]) => {
  const n: Record<string, number> = {};
  for (const w of list) n[w ?? "none"] = (n[w ?? "none"] ?? 0) + 1;
  return Object.entries(n).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
};

const full = await winners();
console.log(`Everybody present: ${count(full)}`);
for (const m of board.members) {
  const without = await winners(m.id);
  const changed = without.filter((w, i) => w !== full[i]).length;
  console.log(`Without ${m.name.padEnd(5)} ${count(without).padEnd(20)} decision changed in ${changed} of ${seeds.length}`);
}
