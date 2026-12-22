import type Anthropic from "@anthropic-ai/sdk";
import { configuredAnthropicClient } from "./anthropic-client.js";
import { createHash } from "node:crypto";
import { extractText } from "unpdf";

import { destroyPdfDocument, openPdfDocument, renderPdfPage } from "../document-understanding/pdf.js";
import { DEFAULT_ANTHROPIC_SCREENING_MODEL } from "./anthropic-screening-runtime.js";
import { vcTransportModel, verifiedChat, VcOpenAIError } from "./openai-model.js";

export type PdfVisionMode = "auto" | "all" | "off";

export interface PdfVisionProvider {
  readonly model: string;
  extractSlide(input: { pageNo: number; pngBuffer: Buffer; nativeText: string; filename: string }): Promise<string>;
}

const SLIDE_VISION_PROMPT = [
  "You are a venture capital document extraction engine reading one page of a pitch deck or financial PDF.",
  "Extract ALL meaningful content visible on this page into clean Markdown:",
  "1. Slide title, headings, bullet points, and footnotes.",
  "2. Every chart, graph, KPI card, and embedded financial table: transcribe exact numbers, units, currencies, time periods, and axis labels (e.g., 'FY2024 ARR: $1.1M -> FY2025 ARR: $4.2M').",
  "3. Keep the original language of the slide (Chinese or English). Never invent or extrapolate numbers that are not visibly shown.",
  "4. Return concise factual Markdown only — no preamble or commentary.",
].join("\n");

export class OpenAiPdfVisionProvider implements PdfVisionProvider {
  constructor(private readonly config: { baseUrl: string; apiKey: string; model: string; maxTokens?: number }) {}
  get model(): string { return vcTransportModel(this.config); }

  async extractSlide(input: { pageNo: number; pngBuffer: Buffer; nativeText: string; filename: string }): Promise<string> {
    const endpoint = `${this.config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const isReasoning = /^(?:gpt-[56]|o1|o3|o4)/iu.test(this.model);
    const tokenLimit = this.config.maxTokens ?? (isReasoning ? 4_000 : 1_800);
    const dataUrl = `data:image/png;base64,${input.pngBuffer.toString("base64")}`;
    const userPrompt = input.nativeText
      ? `File: ${input.filename}, Page ${input.pageNo}.\nNative PDF text layer (may miss charts/images):\n${input.nativeText.slice(0, 1_500)}\n\nTranscribe complete page content including charts/tables:`
      : `File: ${input.filename}, Page ${input.pageNo}. Transcribe all text, tables, and chart data visible on this slide:`;
    const payload = await verifiedChat(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${this.config.apiKey}` },
      body: JSON.stringify({
        model: this.model,
        ...(new URL(endpoint).hostname === "api.openai.com" ? {store:false} : {}),
        ...(isReasoning ? { max_completion_tokens: tokenLimit } : { temperature: 0, max_tokens: tokenLimit }),
        messages: [
          { role: "system", content: SLIDE_VISION_PROMPT },
          {
            role: "user",
            content: [
              { type: "text", text: userPrompt },
              { type: "image_url", image_url: { url: dataUrl, detail: "high" } },
            ],
          },
        ],
      }),
    }, this.model);
    return payload.choices?.[0]?.message?.content?.trim() ?? "";
  }
}

export class AnthropicPdfVisionProvider implements PdfVisionProvider {
  private readonly client: Anthropic;
  constructor(private readonly config: { apiKey: string; baseUrl?: string | undefined; model?: string | undefined; maxTokens?: number }) {
    this.client = configuredAnthropicClient(config.apiKey, config.baseUrl);
  }
  get model(): string { return this.config.model || DEFAULT_ANTHROPIC_SCREENING_MODEL; }

  async extractSlide(input: { pageNo: number; pngBuffer: Buffer; nativeText: string; filename: string }): Promise<string> {
    const userPrompt = input.nativeText
      ? `File: ${input.filename}, Page ${input.pageNo}.\nNative PDF text layer (may miss charts/images):\n${input.nativeText.slice(0, 1_500)}\n\nTranscribe complete page content including charts/tables:`
      : `File: ${input.filename}, Page ${input.pageNo}. Transcribe all text, tables, and chart data visible on this slide:`;
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: this.config.maxTokens ?? 2_000,
      system: SLIDE_VISION_PROMPT,
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: input.pngBuffer.toString("base64") } },
          { type: "text", text: userPrompt },
        ],
      }],
    });
    return response.content.find((block): block is Anthropic.TextBlock => block.type === "text")?.text.trim() ?? "";
  }
}

export interface PdfVisionParserOptions {
  mode?: PdfVisionMode;
  /** In 'auto' mode, pages with fewer non-whitespace chars than this threshold trigger VLM chart/OCR extraction. */
  sparseCharThreshold?: number;
  /** Max pages rendered to images per PDF to bound latency and API cost. */
  maxVisionPages?: number;
  renderWidth?: number;
  /** Injectable page renderer for unit tests. */
  renderPage?: (buffer: Buffer, pageNo: number, width: number) => Promise<Buffer>;
  /** Injectable native PDF text-layer extractor for unit tests. */
  extractNativePages?: (buffer: Buffer) => Promise<string[]>;
}

// Pages kept so a file read for the import form is not sent to the model again when it is then uploaded.
const REMEMBERED_PAGES = 500;

export class VcPdfVisionParser {
  private readonly transcribed = new Map<string, string>();
  private readonly mode: PdfVisionMode;
  private readonly sparseCharThreshold: number;
  private readonly maxVisionPages: number;
  private readonly renderWidth: number;
  private readonly renderPage: (buffer: Buffer, pageNo: number, width: number) => Promise<Buffer>;
  private readonly extractNativePages: (buffer: Buffer) => Promise<string[]>;

  constructor(private readonly provider: PdfVisionProvider, options: PdfVisionParserOptions = {}) {
    this.mode = options.mode ?? "auto";
    this.sparseCharThreshold = options.sparseCharThreshold ?? 120;
    this.maxVisionPages = options.maxVisionPages ?? 25;
    this.renderWidth = options.renderWidth ?? 1_400;
    this.renderPage = options.renderPage ?? renderPdfPage;
    this.extractNativePages = options.extractNativePages ?? defaultExtractNativePages;
  }

  async parsePdfToMarkdown(buffer: Buffer, filename: string, report?: { failedPages: number }): Promise<string> {
    const fileHash = createHash("sha256").update(buffer).digest("hex");
    const nativePages = await this.extractNativePages(buffer);
    const numPages = nativePages.length;

    const renderedSections: string[] = [];
    let visionUsed = 0;
    for (let index = 0; index < numPages; index += 1) {
      const pageNo = index + 1;
      const nativeText = (nativePages[index] ?? "").trim();
      const nonWhitespaceChars = nativeText.replace(/\s+/g, "").length;
      const needsVision = this.mode !== "off" && visionUsed < this.maxVisionPages && (this.mode === "all" || nonWhitespaceChars < this.sparseCharThreshold);
      let finalText = nativeText;
      let usedVisionForPage = false;
      if (needsVision) {
        visionUsed += 1;
        try {
          const pageKey = `${fileHash}:${pageNo}`;
          let visionText = this.transcribed.get(pageKey) ?? "";
          if (!visionText) {
            const png = await this.renderPage(buffer, pageNo, this.renderWidth);
            visionText = (await this.provider.extractSlide({ pageNo, pngBuffer: png, nativeText, filename })).trim();
            if (visionText) {
              if (this.transcribed.size >= REMEMBERED_PAGES) this.transcribed.delete(this.transcribed.keys().next().value!);
              this.transcribed.set(pageKey, visionText);
            }
          }
          if (visionText) {
            finalText = visionText;
            usedVisionForPage = true;
          }
        } catch (error) {
          if (error instanceof VcOpenAIError) throw error;
          // Graceful degradation: retain native PDF text layer if a single page vision call fails.
          if (report) report.failedPages += 1;
        }
      }
      if (finalText.trim()) {
        const heading = usedVisionForPage ? `## 第 ${pageNo} 页 [AI 视觉转写]` : `## 第 ${pageNo} 页`;
        renderedSections.push(`${heading}\n\n${finalText.trim()}`);
      }
    }
    return renderedSections.join("\n\n");
  }
}

async function defaultExtractNativePages(buffer: Buffer): Promise<string[]> {
  const pdf = await openPdfDocument(new Uint8Array(buffer));
  try {
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = Array.isArray(text) ? text : [text];
    return Array.from({ length: pdf.numPages }, (_, index) => pages[index] ?? "");
  } finally {
    await destroyPdfDocument(pdf);
  }
}

export function createPdfVisionParserFromEnv(config?: {
  api?: string;
  apiKey?: string;
  baseUrl?: string | undefined;
  model?: string | undefined;
} | null): VcPdfVisionParser | null {
  const rawMode = (process.env.NXCORE_VC_PDF_VISION ?? "auto").trim().toLowerCase();
  if (rawMode === "off" || rawMode === "false" || rawMode === "0") return null;
  const mode: PdfVisionMode = rawMode === "all" ? "all" : "auto";
  if (config?.api === "anthropic-messages" && config.apiKey) {
    return new VcPdfVisionParser(new AnthropicPdfVisionProvider({ apiKey: config.apiKey, baseUrl: config.baseUrl || undefined, model: config.model || undefined }), { mode });
  }
  if (config?.api === "openai-completions") {
    if (!config.apiKey) throw new VcOpenAIError("auth");
    return new VcPdfVisionParser(new OpenAiPdfVisionProvider({ apiKey: config.apiKey, baseUrl: config.baseUrl || "https://api.openai.com/v1", model: config.model || "" }), { mode });
  }
  const openaiKey = process.env.NXCORE_AI_API_KEY?.trim();
  const openaiUrl = process.env.NXCORE_AI_BASE_URL?.trim();
  const openaiModel = process.env.NXCORE_AI_MODEL?.trim();
  if (openaiKey && openaiUrl && openaiModel) {
    return new VcPdfVisionParser(new OpenAiPdfVisionProvider({ apiKey: openaiKey, baseUrl: openaiUrl, model: openaiModel }), { mode });
  }
  const anthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (anthropicKey) {
    return new VcPdfVisionParser(new AnthropicPdfVisionProvider({ apiKey: anthropicKey, baseUrl: process.env.NXCORE_AI_BASE_URL?.trim() || undefined, model: process.env.NXCORE_AI_MODEL?.trim() || undefined }), { mode });
  }
  return null;
}
