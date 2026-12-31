import { readFileSync } from "node:fs";
import { InMemorySpanExporter, SimpleSpanProcessor, type ReadableSpan } from "@opentelemetry/sdk-trace";
import { AggregationTemporality, InMemoryMetricExporter, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import type { Price } from "../src/config.ts";
import { runDebate } from "../src/engine/debate.ts";
import { RequestSchema, type DebateEvent } from "../src/engine/types.ts";
import { simulated } from "../src/providers/simulated.ts";
import type { Provider } from "../src/providers/types.ts";
import { startTelemetry } from "../src/telemetry/setup.ts";

export const board = JSON.parse(readFileSync(new URL("../boards/platform.json", import.meta.url), "utf8"));
export const PRICE: Price = { input: 3, output: 15 };

/** One telemetry setup for a test file, with exporters that keep everything in memory. */
export function memoryTelemetry() {
  const spans = new InMemorySpanExporter();
  const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const reader = new PeriodicExportingMetricReader({ exporter: metrics, exportIntervalMillis: 3_600_000 });
  const telemetry = startTelemetry({ processors: [new SimpleSpanProcessor({ exporter: spans })], readers: [reader] });
  return {
    telemetry,
    spans: () => spans.getFinishedSpans(),
    reset: () => spans.reset(),
    async metric(name: string) {
      await reader.forceFlush();
      const latest = metrics.getMetrics().at(-1);
      return latest?.scopeMetrics.flatMap((s) => s.metrics).find((m) => m.descriptor.name === name);
    },
  };
}

export type Memory = ReturnType<typeof memoryTelemetry>;

export async function debate(memory: Memory, overrides: object = {}, options: { provider?: Provider; price?: Price | null; timeoutMs?: number } = {}) {
  const events: DebateEvent[] = [];
  const result = await runDebate(RequestSchema.parse({ ...structuredClone(board), ...overrides }), {
    provider: options.provider ?? simulated({ speed: 0 }),
    price: options.price === undefined ? PRICE : options.price,
    live: memory.telemetry.live,
    emit: (e) => events.push(e),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  return { result, events };
}

export const kind = (span: ReadableSpan) => span.attributes["boardroom.span"];
