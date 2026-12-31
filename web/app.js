// @ts-check
import { boardSvg, dollars, esc, seconds, traceSvg } from "./scene.js";
import { apply, emptyView, totals } from "./state.js";

/** @typedef {import("../src/engine/types.ts").Board} Board */

const PRIORITIES = ["reliability", "cost", "simplicity", "security", "speed"];
const SAVED = "agent_boardroom_board";

/** @template {HTMLElement} T @param {string} selector @returns {T} */
const $ = (selector) => /** @type {T} */ (document.querySelector(selector));
const form = /** @type {HTMLFormElement} */ ($("#form"));
const field = (/** @type {string} */ name) => /** @type {HTMLInputElement} */ (form.elements.namedItem(name));

const config = await (await fetch("api/config")).json();
/** @type {Board} */
let board = saved() ?? structuredClone(config.board);
let view = emptyView(board, config.mode);
let startedAt = 0;

function saved() {
  try {
    return JSON.parse(localStorage.getItem(SAVED) ?? "null");
  } catch {
    return null;
  }
}

const choices = (/** @type {string | undefined} */ chosen, /** @type {string} */ none) =>
  `<option value="">${none}</option>` + PRIORITIES.map((p) => `<option${p === chosen ? " selected" : ""}>${p}</option>`).join("");

function drawForm() {
  field("question").value = board.decision.question;
  field("context").value = board.decision.context;
  $("#options").innerHTML = board.decision.options.map((o, i) => `
    <div class="row option" data-i="${i}">
      <b>${esc(o.id)}</b>
      <input aria-label="Option ${esc(o.id)}" name="label" value="${esc(o.label)}" maxlength="90" required>
      <select aria-label="Strong on" name="strong">${choices(o.strengths[0], "strong on")}</select>
      <select aria-label="Weak on" name="weak">${choices(o.weaknesses[0], "weak on")}</select>
      <button type="button" class="quiet" data-remove="option" ${board.decision.options.length <= 2 ? "disabled" : ""}>Remove</button>
    </div>`).join("");
  $("#members").innerHTML = board.members.map((m, i) => `
    <div class="row" data-i="${i}">
      <input aria-label="Name" name="name" value="${esc(m.name)}" maxlength="24" required>
      <input aria-label="Role" name="role" value="${esc(m.role)}" maxlength="48" required>
      <select aria-label="Cares most about" name="first">${choices(m.priorities[0], "cares most about")}</select>
      <select aria-label="Then about" name="second">${choices(m.priorities[1], "then about")}</select>
      <button type="button" class="quiet" data-remove="member" ${board.members.length <= 3 ? "disabled" : ""}>Remove</button>
    </div>`).join("");
  const target = field("target").value;
  field("target").innerHTML = board.members.map((m) => `<option value="${esc(m.id)}"${m.id === target ? " selected" : ""}>${esc(m.name)}</option>`).join("");
}

/** Reads the form back into the board. Traits the form can't show are kept while its two selects are unchanged. */
function readForm() {
  board.decision.question = field("question").value;
  board.decision.context = field("context").value;
  const read = (/** @type {Element} */ row, /** @type {string} */ name) => /** @type {HTMLInputElement} */ (row.querySelector(`[name=${name}]`)).value;
  const merge = (/** @type {string[]} */ old, /** @type {string} */ first) => (/** @type {any} */ (first === (old[0] ?? "") ? old : first ? [first] : []));
  document.querySelectorAll("#options .row").forEach((row, i) => {
    const o = board.decision.options[i];
    if (!o) return;
    o.label = read(row, "label");
    o.strengths = merge(o.strengths, read(row, "strong"));
    o.weaknesses = merge(o.weaknesses, read(row, "weak"));
  });
  document.querySelectorAll("#members .row").forEach((row, i) => {
    const m = board.members[i];
    if (!m) return;
    m.name = read(row, "name");
    m.role = read(row, "role");
    m.priorities = /** @type {any} */ ([...new Set([read(row, "first") || "reliability", read(row, "second")])].filter(Boolean));
  });
  try {
    localStorage.setItem(SAVED, JSON.stringify(board));
  } catch { /* Private windows may refuse. The board still works, it just isn't remembered. */ }
}

function boardChanged() {
  drawForm();
  view = emptyView(board, config.mode);
  draw();
}

let lineCount = 0;
function draw() {
  $("#board").innerHTML = boardSvg(view);
  slide();
  $("#trace").innerHTML = traceSvg(view, { now: view.status === "running" ? performance.now() - startedAt : 0 });
  const list = $("#lines");
  if (view.lines.length < lineCount) {
    list.innerHTML = "";
    lineCount = 0;
  }
  for (const l of view.lines.slice(lineCount)) list.insertAdjacentHTML("beforeend", `<li class="${esc(l.kind)}"><b>${esc(l.who)}</b><span>${esc(l.text)}</span></li>`);
  if (view.lines.length > lineCount) list.scrollTop = list.scrollHeight;
  lineCount = view.lines.length;
  drawTotals();
}

/** The drawing is replaced on each event, so a seat starts from its old place and then moves to the new one. */
const places = new Map();
function slide() {
  for (const g of document.querySelectorAll("#board .seat")) {
    const seat = /** @type {SVGGElement} */ (g);
    const { id, x, y } = seat.dataset;
    const before = places.get(id);
    places.set(id, { x, y });
    if (!before || (before.x === x && before.y === y)) continue;
    seat.style.transition = "none";
    seat.style.transform = `translate(${before.x}px, ${before.y}px)`;
    seat.getBoundingClientRect();
    seat.style.transition = "";
    seat.style.transform = `translate(${x}px, ${y}px)`;
  }
}

function drawTotals() {
  const rows = totals(view).filter((r) => r.turns);
  if (!rows.length) {
    $("#totals").innerHTML = "";
    $("#trace_note").textContent = "Start a debate and its trace is drawn here while it runs.";
    return;
  }
  const calls = [...view.spans.values()].filter((s) => s.kind === "call");
  const failed = calls.filter((s) => s.error).length;
  const link = config.traceUrl && view.traceId ? ` <a href="${esc(config.traceUrl.replace("{id}", view.traceId))}">Open the full trace</a>` : "";
  $("#trace_note").innerHTML = `${calls.length} model calls, ${failed} failed. Trace <code>${esc(view.traceId)}</code>.${link}`;
  $("#totals").innerHTML = `<thead><tr><th>Agent</th><th>Turns</th><th>Failed calls</th><th>Time</th><th>Tokens</th><th>Cost</th></tr></thead><tbody>${rows
    .map((r) => `<tr><td>${esc(r.name)}</td><td>${r.turns}</td><td class="${r.failed ? "bad" : ""}">${r.failed}</td><td>${seconds(r.ms)}</td><td>${r.tokens.toLocaleString("en-US")}</td><td>${dollars(r.cost)}</td></tr>`)
    .join("")}</tbody>`;
}

function showError(/** @type {string} */ text) {
  const box = $("#error");
  box.textContent = text;
  box.hidden = !text;
}

async function start() {
  readForm();
  showError("");
  const kind = field("fault").value;
  const body = { ...board, seed: Math.floor(Math.random() * 1e6), ...(kind ? { fault: { kind, member: field("target").value } } : {}) };
  view = emptyView(structuredClone(board), config.mode);
  startedAt = performance.now();
  draw();
  const button = /** @type {HTMLButtonElement} */ (form.querySelector("[type=submit]"));
  button.disabled = true;
  const tick = setInterval(() => view.status === "running" && draw(), 250);
  try {
    const response = await fetch("api/debates", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok || !response.body) throw new Error((await response.json()).error ?? "The debate could not start");
    let rest = "";
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const lines = (rest + value).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) apply(view, JSON.parse(line));
      draw();
    }
    if (view.status === "running") throw new Error("The connection closed before the debate finished");
  } catch (error) {
    view.status = "failed";
    showError(error instanceof Error ? error.message : "Something went wrong");
  } finally {
    clearInterval(tick);
    button.disabled = false;
    draw();
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void start();
});

form.addEventListener("click", (event) => {
  const button = /** @type {HTMLElement} */ (event.target).closest("button");
  if (!button || button.type === "submit") return;
  if (button.id === "reset") {
    localStorage.removeItem(SAVED);
    board = structuredClone(config.board);
    return boardChanged();
  }
  readForm();
  const i = Number(/** @type {HTMLElement | null} */ (button.closest(".row"))?.dataset.i);
  const { options } = board.decision;
  if (button.dataset.remove === "member") board.members.splice(i, 1);
  if (button.dataset.remove === "option") {
    options.splice(i, 1);
    options.forEach((o, n) => (o.id = "ABCD"[n] ?? "D"));
  }
  if (button.dataset.add === "member" && board.members.length < 7) {
    const used = new Set(board.members.map((m) => m.id));
    let n = 1;
    while (used.has(`member_${n}`)) n++;
    board.members.push({ id: `member_${n}`, name: `Member ${n}`, role: "New role", priorities: ["speed"] });
  }
  if (button.dataset.add === "option" && options.length < 4) options.push({ id: "ABCD"[options.length] ?? "D", label: "New option", strengths: ["speed"], weaknesses: [] });
  boardChanged();
});

$("#mode").textContent = config.mode === "simulated"
  ? "Simulated mode: replies come from rules, and prices are invented"
  : `Live mode: ${config.model} (${config.mode})`;
drawForm();
draw();
