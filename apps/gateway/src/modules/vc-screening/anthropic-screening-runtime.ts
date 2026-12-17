import type Anthropic from "@anthropic-ai/sdk";
import { configuredAnthropicClient } from "./anthropic-client.js";

import { VcImportError } from "./import-service.js";
import { SCREENING_MODULE_OUTPUT_SCHEMA, SCREENING_SYSTEM_PROMPT, type ScreeningModuleInput, type ScreeningModuleRuntime, type UsageSink } from "./screening-agent-service.js";

export const DEFAULT_ANTHROPIC_SCREENING_MODEL = "claude-sonnet-4-6";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";

// Structured outputs reject numeric and string-length constraints; validateOutput still enforces them after parsing.
const UNSUPPORTED_SCHEMA_KEYS = new Set(["minLength", "maxLength", "minimum", "maximum"]);
function structuredOutputSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(structuredOutputSchema);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !UNSUPPORTED_SCHEMA_KEYS.has(key)).map(([key, entry]) => [key, structuredOutputSchema(entry)]));
}
const OUTPUT_SCHEMA = structuredOutputSchema(SCREENING_MODULE_OUTPUT_SCHEMA) as Record<string, unknown>;

export class AnthropicStructuredScreeningRuntime implements ScreeningModuleRuntime {
  readonly parameters: Record<string, unknown>;
  // Adaptive thinking at high effort routinely needs more than the 30s local default per module.
  readonly timeoutMs = 240_000;
  private readonly client: Anthropic;
  constructor(private readonly config: { apiKey: string; baseUrl?: string | undefined; model?: string | undefined; maxTokens?: number; effort?: Effort }) {
    this.client = configuredAnthropicClient(config.apiKey, config.baseUrl);
    this.parameters = { effort: config.effort ?? "high", maxTokens: config.maxTokens ?? 16_000, structuredOutput: true };
  }
  get model(): string { return this.config.model || DEFAULT_ANTHROPIC_SCREENING_MODEL; }
  async evaluate(input: ScreeningModuleInput, signal: AbortSignal, onUsage?: UsageSink): Promise<unknown> {
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: this.config.maxTokens ?? 16_000,
      system: SCREENING_SYSTEM_PROMPT,
      output_config: { effort: this.config.effort ?? "high", format: { type: "json_schema", schema: OUTPUT_SCHEMA } },
      messages: [{ role: "user", content: JSON.stringify({ ...input, outputSchema: undefined }) }],
    }, { signal });
    if (response.usage) onUsage?.({ inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens });
    if (response.stop_reason === "refusal") throw new Error(`screening provider refused: ${response.stop_details?.category ?? "unspecified"}`);
    if (response.stop_reason === "max_tokens") throw new Error("screening provider hit max_tokens before finishing the module");
    const text = response.content.find((block): block is Anthropic.TextBlock => block.type === "text")?.text.trim();
    if (!text) throw new Error("screening provider returned no structured content");
    try { return JSON.parse(text) as unknown; } catch { throw new VcImportError("vc_screening_output_json_invalid", 422); }
  }
}
