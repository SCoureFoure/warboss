/**
 * Local models via Ollama.
 *
 * Points the grunt layer at a local Ollama server, priced at $0, so a local
 * model runs through the same Agent → Ledger path as Claude models. Ollama's
 * `/v1/messages` endpoint is Anthropic-compatible, so the stock SDK client
 * works once its baseURL is redirected.
 */

import Anthropic from "@anthropic-ai/sdk";
import type { ModelSpec } from "./models.ts";
import type { MessagesClient } from "./agent.ts";

export const DEFAULT_LOCAL_URL = "http://127.0.0.1:11434";
export const LOCAL_TIMEOUT_MS = 30 * 60 * 1000;

/** A ModelSpec for a local model id. Every rate is 0 so local calls cost $0 explicitly. */
export function localModelSpec(id: string): ModelSpec {
  if (typeof id !== "string" || id.trim() === "") {
    throw new Error("localModelSpec: id must be a non-empty string");
  }
  return {
    id,
    label: "local:" + id,
    inputPerMTok: 0,
    outputPerMTok: 0,
    cacheReadPerMTok: 0,
    cacheWritePerMTok: 0,
  };
}

/**
 * An Anthropic SDK client aimed at a local Ollama server. SDK retries are off
 * because runLoop already retries a failed call; the timeout is long because a
 * thinking turn on local hardware can run for several minutes.
 */
export function localClient(baseURL?: string): Anthropic {
  const url = baseURL ?? process.env["WARBOSS_LOCAL_URL"] ?? DEFAULT_LOCAL_URL;
  return new Anthropic({
    baseURL: url,
    apiKey: "ollama",
    maxRetries: 0,
    timeout: LOCAL_TIMEOUT_MS,
  });
}

// Compile-time check that localClient's result is usable as a MessagesClient.
const _check: (u?: string) => MessagesClient = localClient;
void _check;
