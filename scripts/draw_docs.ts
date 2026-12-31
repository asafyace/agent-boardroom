/** Runs two debates and draws the pictures in the README from what really happened. */
import { readFile, writeFile } from "node:fs/promises";
import { runDebate } from "../src/engine/debate.ts";
import { RequestSchema, type DebateEvent } from "../src/engine/types.ts";
import { simulated } from "../src/providers/simulated.ts";
import { startTelemetry } from "../src/telemetry/setup.ts";
import { boardSvg, traceSvg } from "../web/scene.js";
import { apply, emptyView } from "../web/state.js";

const themes = {
  light: { ink: "#16202b", muted: "#57636f", line: "#d5dce3", panel: "#f5f7f9", surface: "#ffffff", error: "#cf222e", call: "#257de0", phase: "#8b97a3", root: "#16202b", onSide: "#ffffff", sides: ["#257de0", "#00b894", "#f47230", "#6a4ce2"] },
  dark: { ink: "#eef3f8", muted: "#9ba8b5", line: "#2f3b47", panel: "#17202a", surface: "#0f151c", error: "#ff6a69", call: "#338ced", phase: "#6b7885", root: "#eef3f8", onSide: "#ffffff", sides: ["#338ced", "#00a888", "#e76624", "#9887ef"] },
};
const FONT = `font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Inter, Helvetica, Arial, sans-serif"`;

const board = JSON.parse(await readFile(new URL("../boards/platform.json", import.meta.url), "utf8"));
const telemetry = startTelemetry();
const provider = simulated({ speed: 1 });

for (const [name, fault] of [["healthy", undefined], ["degraded", { kind: "down", member: "iris" }]] as const) {
  const events: DebateEvent[] = [];
  await runDebate(RequestSchema.parse({ ...board, seed: 7, fault }), { provider, price: { input: 3, output: 15 }, live: telemetry.live, emit: (e) => events.push(e) });
  const view = events.reduce(apply, emptyView(board));
  for (const [theme, colors] of Object.entries(themes)) {
    for (const [part, svg] of [["board", boardSvg(view, { colors })], ["trace", traceSvg(view, { colors })]]) {
      await writeFile(new URL(`../docs/${name}_${part}_${theme}.svg`, import.meta.url), svg!.replace("<svg ", `<svg ${FONT} `) + "\n");
    }
  }
}
await telemetry.shutdown();
