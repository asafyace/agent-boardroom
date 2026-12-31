/**
 * Checks the running stack from the outside: starts real debates, then asks Jaeger,
 * Prometheus and Grafana what they saw. Run it after `docker compose up`.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { defaultBoard, startDebate } from "./client.ts";

const APP = process.env.APP_URL ?? "http://localhost:8080";
const JAEGER = process.env.JAEGER_URL ?? "http://localhost:16686";
const PROMETHEUS = process.env.PROMETHEUS_URL ?? "http://localhost:9090";
const GRAFANA = process.env.GRAFANA_URL ?? "http://localhost:3000";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
}

const json = async (url: string, init?: RequestInit): Promise<any> => {
  const response = await fetch(url, init);
  return response.ok ? response.json() : null;
};

async function until<T>(work: () => Promise<T | null | undefined | false>, limitMs: number): Promise<T | null> {
  for (const end = Date.now() + limitMs; Date.now() < end; await sleep(1000)) {
    const value = await work().catch(() => null);
    if (value) return value;
  }
  return null;
}

const query = async (expr: string): Promise<{ metric: Record<string, string>; value: number }[]> => {
  const reply = await json(`${PROMETHEUS}/api/v1/query?query=${encodeURIComponent(expr)}`);
  return (reply?.data?.result ?? []).map((r: any) => ({ metric: r.metric, value: Number(r.value[1]) }));
};
const debates = async () => (await query("sum(boardroom_debates_total)"))[0]?.value ?? 0;

const board = await defaultBoard(APP);
await until(async () => (await query('up{job="collector"} == 1')).length > 0, 60_000);
const before = await debates();

const [healthy, degraded] = await Promise.all([
  startDebate(APP, { ...board, seed: 7 }),
  startDebate(APP, { ...board, seed: 7, fault: { kind: "down", member: "iris" } }),
]);
check("the full board decides", healthy.outcome === "decided", `chose ${healthy.winner}`);
check("the board decides without Iris, and says so", degraded.outcome === "degraded", `chose ${degraded.winner}`);

// A restart of the app starts its counter again from zero, so a lower number is fine as long as it holds both.
const counted = await until(async () => {
  const now = await debates();
  return (now >= before + 2 || (now < before && now >= 2)) && now;
}, 40_000);
check("Prometheus counted both debates", counted !== null, `${before} before, ${counted} after`);
const tokens = await query("sum by (gen_ai_token_type) (gen_ai_client_token_usage_count)");
check("Prometheus has input and output tokens", tokens.length === 2);
const alert = await until(async () => {
  const reply = await json(`${PROMETHEUS}/api/v1/alerts`);
  return reply?.data?.alerts?.find((a: any) => a.labels.alertname === "DecisionWithoutTheWholeBoard" && a.state === "firing");
}, 30_000);
check("the alert for a missing member fires", alert !== null);

// The collector waits 30 seconds before it decides which traces to keep.
const spansOf = (traceId: string) => until(async () => (await json(`${JAEGER}/api/traces/${traceId}`))?.data?.[0]?.spans, 60_000);
const spans = await spansOf(degraded.traceId);
const tag = (span: any, key: string) => span?.tags?.find((t: any) => t.key === key)?.value;
check("Jaeger has the debate that lost a member", spans !== null, `${spans?.length ?? 0} spans`);
const root = spans?.find((s: any) => tag(s, "boardroom.span") === "workflow");
check("its trace names the member who was missing", String(tag(root, "boardroom.absent")).includes("iris"));
check("its trace holds both failed attempts", spans?.filter((s: any) => tag(s, "error.type") === "503" && tag(s, "boardroom.span") === "call").length === 2);
if (process.env.KEEP_HEALTHY_PERCENT === undefined || process.env.KEEP_HEALTHY_PERCENT === "100") {
  check("Jaeger has the healthy debate too", (await spansOf(healthy.traceId)) !== null);
}

const sources = await Promise.all(["prometheus", "jaeger"].map((uid) => json(`${GRAFANA}/api/datasources/uid/${uid}/health`)));
check("Grafana reaches Prometheus and Jaeger", sources.every((s) => s?.status === "OK"));
const dashboard = await json(`${GRAFANA}/api/dashboards/uid/boardroom`);
const panels: any[] = dashboard?.dashboard?.panels ?? [];
const empty: string[] = [];
for (const panel of panels) {
  const reply = await json(`${GRAFANA}/api/ds/query`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ from: "now-15m", to: "now", queries: panel.targets.map((t: any) => ({ ...t, expr: t.expr?.replaceAll("$__range", "15m"), intervalMs: 15_000, maxDataPoints: 100 })) }),
  });
  const rows = reply?.results?.A?.frames?.reduce((n: number, f: any) => n + (f.data.values[0]?.length ?? 0), 0) ?? 0;
  if (!rows) empty.push(panel.title);
}
check("every dashboard panel has data", panels.length > 0 && empty.length === 0, empty.length ? `empty: ${empty.join(", ")}` : `${panels.length} panels`);

console.log(failed ? `\n${failed} checks failed` : "\nThe stack works");
process.exitCode = failed ? 1 : 0;
