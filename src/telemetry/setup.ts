import { context, metrics, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { AggregationType, MeterProvider, PeriodicExportingMetricReader, type MetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, TracerProvider, type SpanProcessor } from "@opentelemetry/sdk-trace";
import { LiveSpans } from "./live.ts";

export interface Telemetry {
  live: LiveSpans;
  exporting: boolean;
  shutdown(): Promise<void>;
}

/**
 * Spans always go to the page, so the trace is visible with nothing else installed.
 * They also go out over OTLP when OTEL_EXPORTER_OTLP_ENDPOINT is set. The exporters
 * read that variable and OTEL_EXPORTER_OTLP_HEADERS themselves, so changing the
 * backend never means changing this code.
 */
export function startTelemetry(options: { processors?: SpanProcessor[]; readers?: MetricReader[] } = {}): Telemetry {
  const live = new LiveSpans();
  const exporting = Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
  const resource = resourceFromAttributes({
    "service.name": process.env.OTEL_SERVICE_NAME ?? "agent-boardroom",
    "service.version": "0.1.0",
    "deployment.environment.name": process.env.DEPLOYMENT_ENVIRONMENT ?? "local",
  });

  const processors: SpanProcessor[] = [live, ...(options.processors ?? [])];
  const readers: MetricReader[] = [...(options.readers ?? [])];
  if (exporting) {
    processors.push(new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }));
    readers.push(new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: 5000 }));
  }

  // The context manager is what lets a span find its parent across awaits.
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  const tracerProvider = new TracerProvider({ resource, spanProcessors: processors });
  trace.setGlobalTracerProvider(tracerProvider);
  const buckets = (instrumentName: string, boundaries: number[]) => ({
    instrumentName,
    aggregation: { type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM as const, options: { boundaries } },
  });
  const meterProvider = new MeterProvider({
    resource,
    readers,
    views: [
      buckets("gen_ai.client.token.usage", [1, 4, 16, 64, 256, 1024, 4096, 16384, 65536]),
      buckets("gen_ai.client.operation.duration", [0.1, 0.25, 0.5, 1, 2, 3, 5, 8, 13, 21, 34]),
    ],
  });
  metrics.setGlobalMeterProvider(meterProvider);

  return {
    live,
    exporting,
    async shutdown() {
      await Promise.allSettled([tracerProvider.shutdown(), meterProvider.shutdown()]);
      trace.disable();
      metrics.disable();
      context.disable();
    },
  };
}
