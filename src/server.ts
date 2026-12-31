import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { priceFrom, providerFrom, type Price } from "./config.ts";
import { expectDebates, runDebate } from "./engine/debate.ts";
import { RequestSchema, type DebateEvent } from "./engine/types.ts";
import type { Provider } from "./providers/types.ts";
import { startTelemetry, type Telemetry } from "./telemetry/setup.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
/** A fixed list, so a request can never reach another file. */
const FILES = new Set(["index.html", "app.js", "state.js", "scene.js", "style.css"]);
const MAX_BODY = 64 * 1024;

export interface ServerOptions {
  provider: Provider;
  price: Price | null;
  telemetry: Telemetry;
  /** Debates that may run at once. Each one makes about 20 model calls. */
  maxRunning?: number;
  timeoutMs?: number;
  traceUrl?: string | undefined;
}

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, "The request is too large");
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "The request is not valid JSON");
  }
}

function send(response: ServerResponse, status: number, body: string | Buffer, type = "application/json"): void {
  response.writeHead(status, {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
  });
  response.end(body);
}

export function createApp(options: ServerOptions) {
  const { provider, price, telemetry, maxRunning = 4 } = options;
  let running = 0;

  async function debate(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // Asking for JSON makes a browser check with this server first, so another site can't start debates.
    if (!request.headers["content-type"]?.startsWith("application/json")) throw new HttpError(415, "Send JSON");
    const parsed = RequestSchema.safeParse(await readJson(request));
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new HttpError(400, `${issue.path.join(".")}: ${issue.message}`);
    }
    if (running >= maxRunning) throw new HttpError(429, "Too many debates are running. Try again in a few seconds");
    running++;
    response.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store", "x-accel-buffering": "no" });
    const emit = (event: DebateEvent) => {
      if (!response.writableEnded && !response.destroyed) response.write(JSON.stringify(event) + "\n");
    };
    try {
      const result = await runDebate(parsed.data, { provider, price, live: telemetry.live, emit, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
      console.log(JSON.stringify({ message: "debate finished", trace_id: result.traceId, outcome: result.outcome, winner: result.winner, absent: result.absent, cost_usd: result.cost }));
    } finally {
      running--;
      response.end();
    }
  }

  return createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url ?? "/", "http://localhost");
      if (request.method === "POST" && pathname === "/api/debates") return await debate(request, response);
      if (request.method !== "GET") throw new HttpError(405, "Method not allowed");
      if (pathname === "/healthz") return send(response, 200, '{"status":"ok"}');
      if (pathname === "/api/config") {
        const board = JSON.parse(await readFile(join(ROOT, "boards/platform.json"), "utf8"));
        return send(response, 200, JSON.stringify({ board, mode: provider.name, model: provider.model, exporting: telemetry.exporting, traceUrl: options.traceUrl ?? null }));
      }
      const file = pathname === "/" ? "index.html" : pathname.slice(1);
      if (!FILES.has(file)) throw new HttpError(404, "Not found");
      return send(response, 200, await readFile(join(ROOT, "web", file)), TYPES[extname(file)]);
    } catch (error) {
      const known = error instanceof HttpError;
      if (!known) console.error(error);
      if (response.headersSent) response.end();
      else send(response, known ? error.status : 500, JSON.stringify({ error: known ? error.message : "Something went wrong" }));
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const provider = providerFrom(process.env);
  const telemetry = startTelemetry();
  expectDebates();
  const server = createApp({ provider, price: priceFrom(process.env, provider), telemetry, traceUrl: process.env.TRACE_URL });
  const host = process.env.HOST ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? 8080);
  server.listen(port, host, () => {
    console.log(`Boardroom is on http://${host === "0.0.0.0" ? "localhost" : host}:${port} (${provider.name} mode, telemetry ${telemetry.exporting ? "sent over OTLP" : "kept in the app"})`);
  });
  const stop = () => {
    server.close();
    void telemetry.shutdown().then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
