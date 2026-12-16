import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import { redact, SecretVault } from "@workbench/core";

/**
 * The small, structured model calls the Idea Room and the Recap make. One
 * interface, so tests use a scripted model and the app uses the developer's key.
 */
export interface ModelRequest<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  /** Short answers by default: these are forms, not essays. */
  maxTokens?: number;
  effort?: "low" | "medium" | "high";
}

export interface ModelReply<T> {
  value: T;
  usd: number;
}

export interface Model {
  name: string;
  json<T>(req: ModelRequest<T>): Promise<ModelReply<T>>;
}

export class ModelError extends Error {}

/** Claude Opus 5.5 list prices, USD per million tokens. */
const PRICE = { input: 4, output: 20 };
export const DEFAULT_MODEL = "claude-opus-5-5";

/** The developer's own Anthropic key (BYOK). Refusals fall back server-side. */
export function anthropicModel(apiKey: string, model = DEFAULT_MODEL, opts: { baseURL?: string } = {}): Model {
  const client = new Anthropic({ apiKey, ...(opts.baseURL ? { baseURL: opts.baseURL } : {}), maxRetries: 2 });
  return {
    name: model,
    async json<T>(req: ModelRequest<T>): Promise<ModelReply<T>> {
      let res;
      try {
        res = await client.beta.messages.parse({
          model,
          max_tokens: req.maxTokens ?? 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          system: req.system,
          messages: [{ role: "user", content: req.prompt }],
          output_config: { effort: req.effort ?? "medium", format: betaZodOutputFormat(req.schema) },
        });
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError) throw new ModelError("Your Anthropic key was rejected. Set a new one in Settings (or `wb key set`).");
        if (e instanceof Anthropic.RateLimitError) throw new ModelError("Anthropic rate limit reached. Try again in a minute.");
        if (e instanceof Anthropic.APIConnectionError) throw new ModelError("Could not reach Anthropic. Check your connection.");
        if (e instanceof Anthropic.APIError) throw new ModelError(`Anthropic said ${e.status}: ${e.message}`);
        throw e;
      }
      const usd = (res.usage.input_tokens * PRICE.input + res.usage.output_tokens * PRICE.output) / 1e6;
      if (res.stop_reason === "refusal") throw new ModelError("The model declined this request. Rephrase it, or fill the form yourself.");
      if (res.stop_reason === "max_tokens") throw new ModelError("The answer was cut off. Try again with less text.");
      if (res.parsed_output == null) throw new ModelError("The model's answer did not match the form. Try again.");
      return { value: res.parsed_output as T, usd };
    },
  };
}

/** A model that answers from a script, in order. For tests and offline demos. */
/**
 * Belt and braces: every coach flow already redacts what it sends, and this
 * wrapper redacts the whole system prompt and prompt once more on the way out.
 */
export function guardedModel(model: Model, vault?: SecretVault): Model {
  return {
    name: model.name,
    json<T>(req: ModelRequest<T>) {
      const v = vault ? vault.clone() : new SecretVault();
      v.learnFrom(`${req.system}\n${req.prompt}`);
      return model.json({ ...req, system: redact(req.system, v), prompt: redact(req.prompt, v) });
    },
  };
}

export function scriptedModel(replies: unknown[], name = "scripted"): Model & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    name,
    prompts,
    async json<T>(req: ModelRequest<T>): Promise<ModelReply<T>> {
      prompts.push(req.prompt);
      if (!replies.length) throw new ModelError("No scripted reply left.");
      const parsed = req.schema.safeParse(replies.shift());
      if (!parsed.success) throw new ModelError(`Scripted reply does not match: ${parsed.error.message}`);
      return { value: parsed.data, usd: 0 };
    },
  };
}
