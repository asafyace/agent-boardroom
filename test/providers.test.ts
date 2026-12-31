import assert from "node:assert/strict";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { priceFrom, providerFrom } from "../src/config.ts";
import { parseReply } from "../src/engine/agent.ts";
import { VoteSchema } from "../src/engine/types.ts";
import { ProviderError, type CompletionRequest } from "../src/providers/types.ts";
import { debate, memoryTelemetry } from "./helpers.ts";

/** A local stand in for the model services. Nothing here talks to the real ones. */
let seen: { path: string; headers: IncomingHttpHeaders; body: any } | undefined;
let answer: { status: number; body: object };
const fake = createServer(async (request, response) => {
  let raw = "";
  for await (const chunk of request) raw += chunk;
  seen = { path: request.url!, headers: request.headers, body: JSON.parse(raw) };
  response.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
});
let baseUrl = "";
before(async () => {
  await new Promise<void>((done) => fake.listen(0, "127.0.0.1", done));
  baseUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
});
after(() => fake.close());
beforeEach(() => {
  seen = undefined;
});

const request = { system: "You are Maya", user: "Vote", seed: 1, attempt: 1, signal: AbortSignal.timeout(5000), task: {} as never } satisfies CompletionRequest;
const env = (name: string) => ({ LLM_PROVIDER: name, LLM_API_KEY: "test-key", LLM_MODEL: "some-model", LLM_BASE_URL: `${baseUrl}/` });

test("anthropic: sends the documented request and reads text and usage", async () => {
  answer = { status: 200, body: { model: "some-model-1", content: [{ type: "thinking" }, { type: "text", text: "hello" }], usage: { input_tokens: 11, output_tokens: 3 } } };
  const done = await providerFrom(env("anthropic")).complete(request);
  assert.deepEqual(done, { text: "hello", model: "some-model-1", inputTokens: 11, outputTokens: 3 });
  assert.equal(seen!.path, "/v1/messages");
  assert.equal(seen!.headers["x-api-key"], "test-key");
  assert.equal(seen!.body.system, "You are Maya");
});

test("openai: sends the documented request and reads text and usage", async () => {
  answer = { status: 200, body: { model: "some-model-1", choices: [{ message: { content: "hello" } }], usage: { prompt_tokens: 11, completion_tokens: 3 } } };
  const done = await providerFrom(env("openai")).complete(request);
  assert.deepEqual(done, { text: "hello", model: "some-model-1", inputTokens: 11, outputTokens: 3 });
  assert.equal(seen!.path, "/v1/chat/completions");
  assert.equal(seen!.headers.authorization, "Bearer test-key");
});

test("an error keeps its status and drops its body, which could repeat the prompt", async () => {
  answer = { status: 429, body: { error: { message: "too many requests for: Vote" } } };
  await assert.rejects(providerFrom(env("openai")).complete(request), (e: ProviderError) => e.type === "429" && !e.message.includes("Vote"));
});

test("a service that can't be reached is reported as a connection error", async () => {
  await assert.rejects(providerFrom({ ...env("openai"), LLM_BASE_URL: "http://127.0.0.1:1" }).complete(request), (e: ProviderError) => e.type === "connection_error");
});

test("a whole debate runs through the live client", async () => {
  const memory = memoryTelemetry();
  const reply = { scores: { A: 4, B: 9, C: 2 }, argument: "B is best.", answer: "B is best.", vote: "B", confidence: 80, condition: "Review it.", question: "Why?", summary: "B won." };
  answer = { status: 200, body: { model: "some-model-1", choices: [{ message: { content: "```json\n" + JSON.stringify(reply) + "\n```" } }], usage: { prompt_tokens: 100, completion_tokens: 50 } } };
  const { result } = await debate(memory, {}, { provider: providerFrom(env("openai")), price: null });
  assert.equal(result.outcome, "decided");
  assert.equal(result.winner, "B");
  assert.ok(memory.spans().some((s) => s.attributes["gen_ai.provider.name"] === "openai" && s.attributes["gen_ai.response.model"] === "some-model-1"));
});

test("half a set of settings stops the app instead of quietly simulating", () => {
  assert.throws(() => providerFrom({ LLM_PROVIDER: "anthropic" }), /LLM_API_KEY and LLM_MODEL/);
  assert.throws(() => providerFrom({ LLM_PROVIDER: "gemini" }), /Use "anthropic" or "openai"/);
  assert.equal(providerFrom({}).name, "simulated");
});

test("a real model has no price until somebody gives one", () => {
  const live = providerFrom(env("openai"));
  assert.equal(priceFrom({}, live), null);
  assert.deepEqual(priceFrom({ PRICE_INPUT: "2.5", PRICE_OUTPUT: "10" }, live), { input: 2.5, output: 10 });
  assert.throws(() => priceFrom({ PRICE_INPUT: "cheap", PRICE_OUTPUT: "10" }, live));
});

test("a reply is read out of the text around it", () => {
  const good = '{"vote": "A", "confidence": 70, "condition": "none"}';
  assert.equal(parseReply(`Here you go:\n\`\`\`json\n${good}\n\`\`\``, VoteSchema).vote, "A");
  assert.throws(() => parseReply("no braces", VoteSchema), (e: ProviderError) => e.type === "invalid_json");
  assert.throws(() => parseReply('{"vote": "A"}', VoteSchema), (e: ProviderError) => e.type === "invalid_reply");
});
