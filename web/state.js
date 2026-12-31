// @ts-check
/** @typedef {import("../src/engine/types.ts").DebateEvent} DebateEvent */
/** @typedef {import("../src/engine/types.ts").SpanView} SpanView */
/** @typedef {import("../src/engine/types.ts").Board} Board */

/**
 * @typedef {object} Seat
 * @property {string} id
 * @property {string} name
 * @property {string} role
 * @property {string | null} side   The option this member backs now.
 * @property {boolean} busy
 * @property {string | null} absent Why the member left the board.
 * @property {number | null} confidence
 *
 * @typedef {object} View
 * @property {Board} board
 * @property {string} mode
 * @property {string | null} traceId
 * @property {string} status
 * @property {string | null} phase
 * @property {Seat[]} seats
 * @property {{ who: string, text: string, kind: string }[]} lines
 * @property {Map<string, SpanView>} spans
 * @property {string | null} winner
 * @property {import("../src/engine/types.ts").TallyRow[]} tally
 */

/** @param {Board} board @returns {View} */
export function emptyView(board, mode = "simulated") {
  return {
    board,
    mode,
    traceId: null,
    status: "idle",
    phase: null,
    seats: board.members.map((m) => ({ id: m.id, name: m.name, role: m.role, side: null, busy: false, absent: null, confidence: null })),
    lines: [],
    spans: new Map(),
    winner: null,
    tally: [],
  };
}

/** Applies one event. The page, the tests and the video all draw from this. @param {View} v @param {DebateEvent} e */
export function apply(v, e) {
  const seat = "member" in e ? v.seats.find((s) => s.id === e.member) : undefined;
  const name = seat?.name ?? "Chair";
  switch (e.type) {
    case "started":
      v.traceId = e.traceId;
      v.status = "running";
      break;
    case "phase":
      v.phase = e.phase;
      break;
    case "thinking":
      if (seat) seat.busy = true;
      break;
    case "opening":
      if (seat) Object.assign(seat, { busy: false, side: e.favorite });
      v.lines.push({ who: name, text: e.text, kind: "opening" });
      break;
    case "question":
      v.lines.push({ who: "Chair", text: e.text, kind: "question" });
      break;
    case "rebuttal":
      if (seat) Object.assign(seat, { busy: false, side: e.favorite });
      v.lines.push({ who: name, text: e.text, kind: e.moved ? "moved" : "rebuttal" });
      break;
    case "vote":
      if (seat) Object.assign(seat, { busy: false, side: e.vote, confidence: e.confidence });
      v.lines.push({ who: name, text: `Votes ${e.vote}, ${e.confidence}% confident. ${e.text}`, kind: "vote" });
      break;
    case "absent":
      if (seat) Object.assign(seat, { busy: false, side: null, absent: e.reason });
      v.lines.push({ who: name, text: `Left the board after two failed attempts (${e.reason}).`, kind: "absent" });
      break;
    case "verdict":
      v.winner = e.winner;
      v.tally = e.tally;
      v.lines.push({ who: "Chair", text: e.text, kind: "verdict" });
      break;
    case "failed":
      v.status = "failed";
      v.lines.push({ who: "Chair", text: `The debate stopped. ${e.reason}.`, kind: "absent" });
      break;
    case "span_started":
    case "span_ended":
      v.spans.set(e.span.id, e.span);
      if (e.span.kind === "workflow" && e.span.end !== null && v.status === "running") v.status = "done";
      break;
  }
  return v;
}

/** What each agent used, for the table under the trace. @param {View} v */
export function totals(v) {
  /** @type {Map<string, { id: string, name: string, turns: number, failed: number, tokens: number, cost: number | null, ms: number }>} */
  const rows = new Map();
  for (const s of [...v.seats, { id: "chair", name: "Chair" }]) rows.set(s.id, { id: s.id, name: s.name, turns: 0, failed: 0, tokens: 0, cost: null, ms: 0 });
  for (const s of v.spans.values()) {
    const row = s.member ? rows.get(s.member) : undefined;
    if (!row || s.end === null) continue;
    if (s.kind === "agent") {
      row.turns += 1;
      row.ms += s.end - s.start;
    }
    if (s.kind === "call") {
      row.tokens += s.tokens;
      if (s.cost !== null) row.cost = (row.cost ?? 0) + s.cost;
      if (s.error) row.failed += 1;
    }
  }
  return [...rows.values()];
}
