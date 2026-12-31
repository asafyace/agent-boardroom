// @ts-check
/** @typedef {import("./state.js").View} View */
/** @typedef {import("../src/engine/types.ts").SpanView} SpanView */

/** Draws with CSS variables on the page. A renderer without CSS passes its own colors. */
export const PAGE_COLORS = {
  ink: "var(--ink)", muted: "var(--muted)", line: "var(--line)", panel: "var(--panel)", surface: "var(--surface)",
  error: "var(--error)", call: "var(--call)", phase: "var(--phase)", root: "var(--root)", onSide: "var(--on-side)",
  sides: ["var(--side-a)", "var(--side-b)", "var(--side-c)", "var(--side-d)"],
};

/** @param {unknown} value */
export const esc = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** @param {string} text @param {number} max @param {number} lines */
function wrap(text, max, lines) {
  const out = [""];
  for (const word of text.split(/\s+/)) {
    const last = out[out.length - 1] ?? "";
    if (last && `${last} ${word}`.length > max) out.push(word);
    else out[out.length - 1] = last ? `${last} ${word}` : word;
  }
  if (out.length > lines) {
    out.length = lines;
    out[lines - 1] = `${(out[lines - 1] ?? "").slice(0, max - 1)}…`;
  }
  return out.map((l) => (l.length > max + 4 ? `${l.slice(0, max)}…` : l));
}

/** @param {number} ms */
export const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
/** @param {number | null} cost */
export const dollars = (cost) => (cost === null ? "n/a" : `$${cost.toFixed(4)}`);

/**
 * Where everybody stands: one column for each option, and each member in the column they back.
 * @param {View} v
 * @param {{ colors?: typeof PAGE_COLORS, width?: number, positions?: Map<string, { x: number, y: number }> }} [o]
 */
export function boardSvg(v, o = {}) {
  const c = o.colors ?? PAGE_COLORS;
  const w = o.width ?? 960;
  const options = v.board.decision.options;
  const waiting = 150;
  const col = (w - waiting) / options.length;
  const h = 300;
  const perRow = Math.max(1, Math.floor((col - 20) / 78));
  /** @type {string[]} */
  const out = [];
  options.forEach((opt, i) => {
    const x = waiting + i * col;
    const won = v.winner === opt.id;
    const row = v.tally.find((t) => t.option === opt.id);
    out.push(`<rect x="${x + 6}" y="6" width="${col - 12}" height="${h - 12}" rx="10" style="fill:${c.panel};stroke:${won ? c.sides[i] : c.line};stroke-width:${won ? 3 : 1}"/>`);
    out.push(`<rect x="${x + 20}" y="22" width="26" height="26" rx="6" style="fill:${c.sides[i]}"/>`);
    out.push(`<text x="${x + 33}" y="40.5" text-anchor="middle" font-size="15" font-weight="700" style="fill:${c.onSide}">${esc(opt.id)}</text>`);
    wrap(opt.label, Math.floor((col - 76) / 7.4), 3).forEach((l, n) => out.push(`<text x="${x + 56}" y="${35 + n * 18}" font-size="14" font-weight="600" style="fill:${c.ink}">${esc(l)}</text>`));
    if (row) out.push(`<text x="${x + 20}" y="${h - 22}" font-size="13" style="fill:${won ? c.ink : c.muted}" font-weight="${won ? 700 : 400}">${won ? "Chosen: " : ""}${row.votes} ${row.votes === 1 ? "vote" : "votes"}, weight ${row.weight.toFixed(2)}</text>`);
  });
  /** @type {Map<string, number>} */
  const filled = new Map();
  v.seats.forEach((s, seatIndex) => {
    const i = options.findIndex((x) => x.id === s.side);
    const key = i < 0 ? "none" : String(i);
    const n = filled.get(key) ?? 0;
    filled.set(key, n + 1);
    let x;
    let y;
    if (i < 0) {
      x = 40 + (seatIndex % 2) * 66;
      y = 60 + Math.floor(seatIndex / 2) * 66;
    } else {
      x = waiting + i * col + 52 + (n % perRow) * 78;
      y = 126 + Math.floor(n / perRow) * 74;
    }
    const at = o.positions?.get(s.id) ?? { x, y };
    if (o.positions && !o.positions.has(s.id)) o.positions.set(s.id, at);
    const fill = s.absent ? c.surface : i < 0 ? c.phase : c.sides[i];
    out.push(`<g class="seat" style="transform:translate(${at.x}px,${at.y}px)" transform="translate(${at.x} ${at.y})" data-x="${x}" data-y="${y}" data-id="${esc(s.id)}">`);
    if (s.busy) out.push(`<circle class="busy" r="25" style="fill:none;stroke:${c.ink};stroke-width:2;stroke-dasharray:6 7"/>`);
    out.push(`<circle r="20" style="fill:${fill};stroke:${s.absent ? c.error : "none"};stroke-width:2"/>`);
    out.push(`<text y="5.5" text-anchor="middle" font-size="16" font-weight="700" style="fill:${s.absent ? c.error : c.onSide}">${s.absent ? "×" : esc([...s.name][0] ?? "?")}</text>`);
    out.push(`<text y="37" text-anchor="middle" font-size="12.5" style="fill:${s.absent ? c.muted : c.ink}">${esc(s.name.slice(0, 11))}</text></g>`);
  });
  const label = v.seats.map((s) => `${s.name}: ${s.absent ? "left the board" : s.side ? `backs ${s.side}` : "undecided"}`).join(", ");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${esc(label)}">${out.join("")}</svg>`;
}

const PHASE_NAMES = { openings: "openings", "cross examination": "cross examination", vote: "vote", verdict: "verdict" };

/**
 * The trace. Model calls are drawn inside the bar of the agent that made them, so
 * a failed attempt shows up as a red piece of an otherwise normal turn.
 * @param {View} v
 * @param {{ colors?: typeof PAGE_COLORS, width?: number, now?: number, rows?: number }} [o]
 */
export function traceSvg(v, o = {}) {
  const c = o.colors ?? PAGE_COLORS;
  const w = o.width ?? 960;
  const spans = [...v.spans.values()].sort((a, b) => a.start - b.start);
  const root = spans.find((s) => s.kind === "workflow");
  const rowH = 23;
  const left = 214;
  const right = w - 168;
  /** @type {{ span: SpanView, depth: number, calls: SpanView[] }[]} */
  const rows = [];
  if (root) rows.push({ span: root, depth: 0, calls: [] });
  for (const phase of spans.filter((s) => s.kind === "phase")) {
    rows.push({ span: phase, depth: 1, calls: [] });
    for (const agent of spans.filter((s) => s.kind === "agent" && s.parent === phase.id)) {
      rows.push({ span: agent, depth: 2, calls: spans.filter((s) => s.kind === "call" && s.parent === agent.id) });
    }
  }
  const now = Math.max(o.now ?? 0, ...spans.map((s) => s.end ?? s.start), 1);
  const total = root?.end ?? now;
  const scale = (right - left) / Math.max(total, 1000);
  const x = (/** @type {number} */ t) => left + t * scale;
  const top = 34;
  const h = top + Math.max(rows.length, o.rows ?? 0, 1) * rowH + 10;
  const seconds10 = Math.max(total, 1000) / 1000;
  const step = [0.2, 0.5, 1, 2, 5, 10, 20, 30, 60].find((s) => seconds10 / s <= 9) ?? 120;
  /** @type {string[]} */
  const out = [];
  for (let t = 0; t <= seconds10 + 1e-6; t += step) {
    const at = x(t * 1000);
    out.push(`<line x1="${at.toFixed(1)}" y1="24" x2="${at.toFixed(1)}" y2="${h - 6}" style="stroke:${c.line};stroke-width:1"/>`);
    out.push(`<text x="${at.toFixed(1)}" y="16" text-anchor="middle" font-size="11.5" style="fill:${c.muted}">${Number(t.toFixed(1))} s</text>`);
  }
  out.push(`<text x="${w - 84}" y="16" text-anchor="end" font-size="11.5" style="fill:${c.muted}">tokens</text><text x="${w - 6}" y="16" text-anchor="end" font-size="11.5" style="fill:${c.muted}">cost</text>`);
  rows.forEach(({ span: s, depth, calls }, i) => {
    const y = top + i * rowH;
    const end = s.end ?? now;
    const name = depth === 0 ? "boardroom" : depth === 1 ? (PHASE_NAMES[/** @type {keyof typeof PHASE_NAMES} */ (s.name)] ?? s.name) : s.name.replace("invoke_agent ", "");
    const failed = s.error || calls.some((k) => k.error);
    out.push(`<text x="${6 + depth * 16}" y="${y + 14.5}" font-size="13" font-weight="${depth < 2 ? 600 : 400}" style="fill:${s.error ? c.error : c.ink}">${s.error ? "× " : ""}${esc(name.slice(0, 24))}</text>`);
    const bar = (/** @type {number} */ a, /** @type {number} */ b, /** @type {string} */ fill, inset = 0) =>
      `<rect x="${x(a).toFixed(1)}" y="${y + 4 + inset}" width="${Math.max(2, x(b) - x(a)).toFixed(1)}" height="${14 - inset * 2}" rx="3" style="fill:${fill}"/>`;
    if (depth < 2) out.push(bar(s.start, end, s.error ? c.error : depth === 0 ? c.root : c.phase, depth === 0 ? 0 : 4));
    else if (!calls.length) out.push(bar(s.start, end, c.call));
    let labelAt = x(end) + 6;
    calls.forEach((k) => {
      out.push(bar(k.start, Math.max(k.end ?? now, k.start), k.error ? c.error : c.call));
      if (k.error) {
        out.push(`<text x="${labelAt.toFixed(1)}" y="${y + 15}" font-size="11.5" font-weight="600" style="fill:${c.error}">× ${esc(k.error)}</text>`);
        labelAt += 24 + k.error.length * 6.6;
      }
    });
    const own = depth === 2 ? calls : depth === 0 ? spans.filter((k) => k.kind === "call") : spans.filter((k) => k.kind === "call" && spans.some((a) => a.id === k.parent && a.parent === s.id));
    const tokens = own.reduce((sum, k) => sum + k.tokens, 0);
    const priced = own.filter((k) => k.cost !== null);
    if (tokens) out.push(`<text x="${w - 84}" y="${y + 14.5}" text-anchor="end" font-size="12" style="fill:${failed ? c.error : c.muted}">${tokens.toLocaleString("en-US")}</text>`);
    if (priced.length) out.push(`<text x="${w - 6}" y="${y + 14.5}" text-anchor="end" font-size="12" style="fill:${failed ? c.error : c.muted}">${dollars(priced.reduce((sum, k) => sum + (k.cost ?? 0), 0))}</text>`);
  });
  const failures = spans.filter((s) => s.kind === "call" && s.error).length;
  const label = `Trace with ${spans.length} spans and ${failures} failed model calls`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${label}">${out.join("")}</svg>`;
}
