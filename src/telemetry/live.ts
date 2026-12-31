import type { Context, Span as ApiSpan } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace";
import type { DebateEvent, SpanView } from "../engine/types.ts";

type Listener = (event: Extract<DebateEvent, { type: "span_started" | "span_ended" }>) => void;

const ms = ([seconds, nanos]: [number, number]) => seconds * 1000 + nanos / 1e6;

/** Hands each span of one trace to whoever is watching that debate, as it starts and as it ends. */
export class LiveSpans implements SpanProcessor {
  #watchers = new Map<string, { listener: Listener; origin: number }>();

  /** Call with the first span of a trace. Returns a function that stops watching. */
  watch(root: ApiSpan, listener: Listener): () => void {
    const span = root as unknown as ReadableSpan;
    const { traceId } = root.spanContext();
    this.#watchers.set(traceId, { listener, origin: ms(span.startTime) });
    this.#send("span_started", span);
    return () => this.#watchers.delete(traceId);
  }

  onStart(span: Span, _context: Context): void {
    this.#send("span_started", span as unknown as ReadableSpan);
  }

  onEnd(span: ReadableSpan): void {
    this.#send("span_ended", span);
  }

  #send(type: "span_started" | "span_ended", span: ReadableSpan): void {
    const watcher = this.#watchers.get(span.spanContext().traceId);
    if (!watcher) return;
    const a = span.attributes;
    const view: SpanView = {
      id: span.spanContext().spanId,
      parent: span.parentSpanContext?.spanId ?? null,
      name: span.name,
      kind: a["boardroom.span"] as SpanView["kind"],
      member: (a["gen_ai.agent.id"] as string) ?? null,
      start: Math.round(ms(span.startTime) - watcher.origin),
      end: type === "span_ended" ? Math.round(ms(span.endTime) - watcher.origin) : null,
      error: (a["error.type"] as string) ?? null,
      tokens: Number(a["gen_ai.usage.input_tokens"] ?? 0) + Number(a["gen_ai.usage.output_tokens"] ?? 0),
      cost: (a["boardroom.cost_usd"] as number) ?? null,
    };
    watcher.listener({ type, span: view });
  }

  async forceFlush(): Promise<void> {}
  async shutdown(): Promise<void> {
    this.#watchers.clear();
  }
}
