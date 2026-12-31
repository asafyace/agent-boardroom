import { ProviderError, type Completion, type CompletionRequest, type Provider } from "./types.ts";

const MAX_OUTPUT_TOKENS = 2000;

interface Settings {
  key: string;
  model: string;
  baseUrl?: string | undefined;
}

async function post(url: string, headers: Record<string, string>, body: object, signal: AbortSignal): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ProviderError("connection_error", "Could not reach the model service");
  }
  // The body of an error can repeat the prompt, so only the status goes further.
  if (!response.ok) throw new ProviderError(String(response.status), `The model service answered ${response.status}`);
  return response.json();
}

export function anthropic({ key, model, baseUrl = "https://api.anthropic.com" }: Settings): Provider {
  return {
    name: "anthropic",
    model,
    async complete(r: CompletionRequest): Promise<Completion> {
      const data = await post(
        `${baseUrl}/v1/messages`,
        { "x-api-key": key, "anthropic-version": "2023-06-01" },
        { model, max_tokens: MAX_OUTPUT_TOKENS, system: r.system, messages: [{ role: "user", content: r.user }] },
        r.signal,
      );
      const parts = (data.content ?? []) as { type: string; text?: string }[];
      return {
        text: parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join(""),
        model: data.model ?? model,
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      };
    },
  };
}

export function openai({ key, model, baseUrl = "https://api.openai.com" }: Settings): Provider {
  return {
    name: "openai",
    model,
    async complete(r: CompletionRequest): Promise<Completion> {
      const data = await post(
        `${baseUrl}/v1/chat/completions`,
        { authorization: `Bearer ${key}` },
        { model, messages: [{ role: "system", content: r.system }, { role: "user", content: r.user }] },
        r.signal,
      );
      return {
        text: data.choices?.[0]?.message?.content ?? "",
        model: data.model ?? model,
        inputTokens: data.usage?.prompt_tokens ?? 0,
        outputTokens: data.usage?.completion_tokens ?? 0,
      };
    },
  };
}
