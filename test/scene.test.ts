import assert from "node:assert/strict";
import { test } from "node:test";
import { boardSvg, traceSvg } from "../web/scene.js";
import { apply, emptyView } from "../web/state.js";
import { board, debate, memoryTelemetry } from "./helpers.ts";

const memory = memoryTelemetry();

async function finished(overrides: object = {}) {
  const { events } = await debate(memory, overrides);
  return events.reduce(apply, emptyView(structuredClone(board)));
}

test("text from a board can't become markup", () => {
  const hostile = structuredClone(board);
  hostile.members[0].name = `<img src=x>`;
  hostile.decision.options[0].label = `</text><script>alert(1)</script>`;
  const svg = boardSvg(emptyView(hostile));
  assert.ok(!svg.includes("<script") && !svg.includes("<img"));
});

test("the board shows the choice and who left", async () => {
  const svg = boardSvg(await finished({ fault: { kind: "down", member: "iris" } }));
  assert.match(svg, /Chosen: /);
  assert.match(svg, /Iris: left the board/);
});

test("the trace has a row for each phase and turn, and names each failure", async () => {
  const view = await finished({ fault: { kind: "bad_json", member: "lena" } });
  const svg = traceSvg(view);
  for (const name of ["boardroom", "openings", "cross examination", "vote", "verdict", "Lena", "Chair"]) assert.ok(svg.includes(`>${name}</text>`), name);
  assert.ok(svg.includes("× invalid_json"));
  assert.ok(!svg.includes("NaN"));
});

test("both drawings work before anything has happened", () => {
  const view = emptyView(board);
  assert.ok(!boardSvg(view).includes("NaN") && !traceSvg(view).includes("NaN"));
});
