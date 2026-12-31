import type { FaultLine, Option, Scores, TallyRow, Vote } from "./types.ts";

export function favorite(scores: Scores, options: Option[]): string {
  let best = options[0]!.id;
  for (const o of options) if ((scores[o.id] ?? 0) > (scores[best] ?? 0)) best = o.id;
  return best;
}

/** How far apart two members are: the sum of their score gaps over all options. */
export function distance(a: Scores, b: Scores, options: Option[]): number {
  return options.reduce((sum, o) => sum + Math.abs((a[o.id] ?? 5) - (b[o.id] ?? 5)), 0);
}

/**
 * The pairs that disagree most, widest first. A pair is worth a question only if
 * the two back different options, and nobody is questioned twice.
 */
export function faultLines(positions: Map<string, Scores>, options: Option[], max = 2): FaultLine[] {
  const ids = [...positions.keys()];
  const pairs: FaultLine[] = [];
  ids.forEach((a, i) => {
    for (const b of ids.slice(i + 1)) {
      const sa = positions.get(a)!;
      const sb = positions.get(b)!;
      if (favorite(sa, options) !== favorite(sb, options)) pairs.push({ a, b, gap: distance(sa, sb, options) });
    }
  });
  pairs.sort((x, y) => y.gap - x.gap);
  const used = new Set<string>();
  return pairs
    .filter((p) => {
      if (used.has(p.a) || used.has(p.b)) return false;
      used.add(p.a).add(p.b);
      return true;
    })
    .slice(0, max);
}

/**
 * Votes weighted by confidence. A tie goes to the option with more votes, then to
 * the higher average score, then to the order on the ballot, so a result never
 * depends on which agent answered first.
 */
export function tally(votes: Map<string, Vote>, positions: Map<string, Scores>, options: Option[]): TallyRow[] {
  const average = (id: string) => {
    const all = [...positions.values()];
    return all.reduce((sum, s) => sum + (s[id] ?? 5), 0) / Math.max(1, all.length);
  };
  return options
    .map((o, order) => {
      const mine = [...votes.values()].filter((v) => v.vote === o.id);
      const weight = Math.round(mine.reduce((sum, v) => sum + v.confidence, 0)) / 100;
      return { row: { option: o.id, votes: mine.length, weight }, average: average(o.id), order };
    })
    .sort((x, y) => y.row.weight - x.row.weight || y.row.votes - x.row.votes || y.average - x.average || x.order - y.order)
    .map((x) => x.row);
}
