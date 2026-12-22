import { channel } from "node:diagnostics_channel";

export const VC_OPENAI_MODEL = "gpt-6.2-sol";
export function isSolModel(model: unknown): model is string {
  if (model === VC_OPENAI_MODEL) return true;
  if (typeof model !== "string" || !/^gpt-6\.2-sol-\d{4}-\d{2}-\d{2}$/.test(model)) return false;
  const date = model.slice(-10);
  const day = new Date(date);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date;
}

// The underlying adapter is also used for non-GPT models on compatible servers.
export function vcTransportModel(config: { baseUrl: string; model?: string | undefined }): string {
  const model = config.model?.trim();
  if (!model || /^(?:openai\/)?(?:gpt-|o\d)/i.test(model)) return VC_OPENAI_MODEL;
  return new URL(config.baseUrl).hostname === "api.openai.com" ? VC_OPENAI_MODEL : model;
}

type ErrorCode = "model_mismatch" | "model_unavailable" | "auth" | "rate" | "invalid" | "provider" | "unsupported_format";
export class VcOpenAIError extends Error {
  constructor(readonly code: ErrorCode) { super(code); }
}

type ChatPayload = {
  model?: unknown;
  choices?: Array<{ message?: { content?: string | null } }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { code?: unknown; param?: unknown; message?: unknown };
};

// Private, opt-in observation for tests and local diagnostics. Never emit headers,
// request/response bodies, provider error strings or unverified model names.
const receipts = channel("proofdeck.openai.receipt");
const tokens = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
export type VCModelReceipt = {
  status: number | null; requestId: string | null; model: string | null;
  inputTokens: number | null; outputTokens: number | null;
};

export async function verifiedChat(
  endpoint: string, request: RequestInit, expected: string,
  onUsage?: (usage: {inputTokens: number; outputTokens: number}) => void,
  onReceipt?: (receipt: VCModelReceipt) => void,
): Promise<ChatPayload> {
  const record = (receipt: VCModelReceipt) => {
    onReceipt?.(receipt);
    if (receipts.hasSubscribers) receipts.publish({...receipt});
  };
  let res: Response;
  try {
    res = await fetch(endpoint, { ...request, redirect: "error" });
  } catch {
    record({status:null, requestId:null, model:null, inputTokens:null, outputTokens:null});
    throw new VcOpenAIError("provider");
  }
  const data: ChatPayload | null = await res.json().catch(() => null);
  const inputTokens = tokens(data?.usage?.prompt_tokens);
  const outputTokens = tokens(data?.usage?.completion_tokens);
  if (onReceipt || receipts.hasSubscribers) {
    const id = res.headers?.get("x-request-id");
    record({
      status: res.status,
      requestId: id && /^(?:req_[a-zA-Z0-9_-]{1,100}|[0-9a-f]{32})$/.test(id) ? id : null,
      model: isSolModel(data?.model) ? data.model : null,
      inputTokens, outputTokens
    });
  }
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new VcOpenAIError("auth");
    if (res.status === 429) throw new VcOpenAIError("rate");
    if (res.status === 404 || data?.error?.code === "model_not_found" || data?.error?.param === "model") {
      throw new VcOpenAIError("model_unavailable");
    }
    if (res.status === 400 && (data?.error?.param === "response_format" ||
      (typeof data?.error?.message === "string" && /response_format|json_schema/iu.test(data.error.message)))) {
      throw new VcOpenAIError("unsupported_format");
    }
    throw new VcOpenAIError("provider");
  }
  if (inputTokens !== null || outputTokens !== null) onUsage?.({inputTokens: inputTokens ?? 0, outputTokens: outputTokens ?? 0});
  if (!data || typeof data !== "object") throw new VcOpenAIError("invalid");
  if (expected === VC_OPENAI_MODEL && !isSolModel(data.model)) throw new VcOpenAIError("model_mismatch");
  return data;
}
