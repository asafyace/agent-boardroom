import { anthropic, openai } from "./providers/live.ts";
import { simulated } from "./providers/simulated.ts";
import type { Provider } from "./providers/types.ts";

type Env = Record<string, string | undefined>;

export interface Price {
  input: number;
  output: number;
}

/** Half a set of settings is a mistake, so it stops the app instead of quietly falling back to simulated mode. */
export function providerFrom(env: Env): Provider {
  const name = env.LLM_PROVIDER?.trim();
  if (!name) return simulated({ speed: Number(env.SIMULATION_SPEED ?? 1) });
  if (name !== "anthropic" && name !== "openai") throw new Error(`LLM_PROVIDER is "${name}". Use "anthropic" or "openai", or leave it empty.`);
  if (!env.LLM_API_KEY || !env.LLM_MODEL) throw new Error("LLM_PROVIDER is set, so LLM_API_KEY and LLM_MODEL are needed too.");
  const settings = { key: env.LLM_API_KEY, model: env.LLM_MODEL, baseUrl: env.LLM_BASE_URL?.replace(/\/+$/, "") || undefined };
  return name === "anthropic" ? anthropic(settings) : openai(settings);
}

/** Dollars per million tokens. Real prices change, so the app never guesses one: no price means no cost is reported. */
export function priceFrom(env: Env, provider: Provider): Price | null {
  if (env.PRICE_INPUT && env.PRICE_OUTPUT) {
    const price = { input: Number(env.PRICE_INPUT), output: Number(env.PRICE_OUTPUT) };
    if (!(price.input >= 0 && price.output >= 0)) throw new Error("PRICE_INPUT and PRICE_OUTPUT must be numbers.");
    return price;
  }
  return provider.name === "simulated" ? { input: 3, output: 15 } : null;
}
