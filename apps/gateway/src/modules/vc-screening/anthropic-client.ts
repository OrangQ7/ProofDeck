import Anthropic from "@anthropic-ai/sdk";

/** The SDK appends /v1/messages. Honor the configured proxy and strip only a terminal API version. */
export function configuredAnthropicClient(apiKey: string | undefined, baseUrl?: string): Anthropic {
  const endpoint = baseUrl?.trim().replace(/\/+$/, "").replace(/\/v1$/, "");
  return new Anthropic({ apiKey, ...(endpoint ? { baseURL: endpoint } : {}) });
}
