/** Shared guardrails for the public benchmark and the ad hoc analyst CLI. */
import { mkdir, mkdtemp } from "node:fs/promises";
import { isSolModel } from "../src/modules/vc-screening/openai-model.js";
import { DEFAULT_ANALYST_MODEL, type ModelReceipt } from "../src/modules/vc-screening/analyst-service.js";

export function rejectComparison(args: string[]) {
  if (args.some(arg => arg === "--compare" || arg.startsWith("--compare="))) {
    throw Error("--compare is disabled. Only " + DEFAULT_ANALYST_MODEL + " is supported. No request sent.");
  }
}

export function evaluationConfig(apiKey: string) {
  return { provider: "openai", apiKey, model: DEFAULT_ANALYST_MODEL, independentReview: true } as const;
}

/** Only called for explicit online runs. Never include the provider response body or secret in errors. */
export async function checkAccess(apiKey: string | undefined, request = fetch) {
  const key = apiKey?.trim();
  if (!key) throw Error("OPENAI_API_KEY is missing. No model request sent.");
  let response: Response;
  try {
    response = await request("https://api.openai.com/v1/models", {
      method: "GET", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: "Bearer " + key },
    });
  } catch (err) {
    const e = err as {name?:string;cause?:{code?:string}};
    const code = e?.cause?.code ?? "";
    const kind = ["ENOTFOUND","EAI_AGAIN"].includes(code) ? "DNS"
      : e?.name === "TimeoutError" || ["ETIMEDOUT","UND_ERR_CONNECT_TIMEOUT"].includes(code) ? "timeout"
      : /^(?:CERT_|ERR_TLS_|UNABLE_TO_VERIFY_|SELF_SIGNED_)/.test(code) ? "TLS"
      : ["ECONNREFUSED","ECONNRESET","ENETUNREACH","EHOSTUNREACH"].includes(code) ? "connection"
      : "network";
    throw Error("OpenAI model list unreachable (" + kind + "). No model request sent.");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("OpenAI model list HTTP " + response.status + ". No model request sent.");
  }
  const body = await response.json().catch(() => null) as { data?: unknown } | null;
  const data = body?.data;
  if (!Array.isArray(data)) throw Error("Unexpected OpenAI model list. No model request sent.");
  if (!data.some(row => row?.id === DEFAULT_ANALYST_MODEL)) {
    throw Error("Unavailable model: " + DEFAULT_ANALYST_MODEL + ". No model request sent.");
  }
  return key;
}

/** Creation is atomic. A live directory remains reserved even after power loss, until manually audited. */
export async function reserveOutput(path: string, live: boolean) {
  try { await mkdir(path); return path; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (live) throw Error("Previous or concurrent run detected. Refusing a repeat charge. Inspect " + path);
    return mkdtemp(path + "-");
  }
}

type Evidence = { id: string; materialTitle: string; locationValue: string; quotedText: string };
interface Sample {
  findings: { sources: { evidenceId: string; title: string; location: string; quote: string }[] }[];
  reason: string | null;
  partial: boolean;
  reviewedBy?: string;
  issues: { code: string }[];
  receipts: ModelReceipt[];
  traces: { phase: string; model: string; digest: string; round: number }[];
}
const attributed = isSolModel;

export function measure(result: Sample, evidence: Evidence[], live: boolean, seenIds = new Set<string>()) {
  const { traces, receipts, findings, reason } = result;
  const citations = findings.flatMap(f => f.sources);
  const sourceMatches = citations.filter(s => s.quote.trim() && evidence.some(e =>
    e.id === s.evidenceId && e.materialTitle === s.title && e.locationValue === s.location &&
    e.quotedText.replace(/\s+/g, " ").includes(s.quote))).length;
  const citationsOk = citations.length > 0 && sourceMatches === citations.length && findings.every(f => f.sources.length);
  const initialDigest = traces.find(t => t.phase === "initial")?.digest ?? null;
  // Keep attempts separate from unique attributable token receipts. A repeated
  // provider ID must never inflate usage or certify a second question.
  const verified = receipts.filter(r => live && r.status === 200 && attributed(r.model) && r.standardTier!==false &&
    !!r.requestId && /^[\w-]{1,128}$/.test(r.requestId) && !r.requestId.includes("sk-") && !!r.finish &&
    Number.isSafeInteger(r.inputTokens) && (r.inputTokens ?? 0) > 0 &&
    Number.isSafeInteger(r.outputTokens) && (r.outputTokens ?? 0) > 0).filter(r=>{
      if(seenIds.has(r.requestId!))return false;
      seenIds.add(r.requestId!);
      return true;
    });
  const calls = live ? Math.max(traces.length, receipts.length) : 0;
  const apiVerified = calls > 0 && verified.length === calls;
  const ordered = traces.every((t,i)=>t.round===i+1 && /^[0-9a-f]{64}$/.test(t.digest) &&
    (i===0 ? t.phase==="initial" : i===1 ? ["review","lookup","repair"].includes(t.phase) : t.phase==="review"));
  // Never score a silent fallback, unmatched citation or unauthenticated response as successful.
  const usable = findings.length > 0 && citationsOk && (!live || verified.length > 0);
  const reviewed = !!result.reviewedBy && (!live || !!attributed(result.reviewedBy)) && traces.some(t => t.phase === "review");
  const complete = usable && !result.partial && !reason && (!live || (apiVerified && reviewed &&
    traces.at(-1)?.phase==="review" && receipts.at(-1)?.finish==="stop"));
  const httpError = receipts.find(r => r.status !== 200);
  const transportError = [reason, ...result.issues.map(i => i.code)].find(code =>
    code && /^(?:(?:dns|auth|limit|endpoint|request|provider)_error|timeout|offline)$/.test(code));
  const stop = !live || (!calls && (reason === "one_file" || reason === "empty")) ? null
    : httpError ? "http_" + httpError.status
    : transportError ? transportError
    : calls > 3 || !ordered || !initialDigest || calls !== receipts.length || calls !== traces.length ? "incomplete_request_trace"
    : receipts.some(r => !attributed(r.model)) || traces.some(t => t.model !== DEFAULT_ANALYST_MODEL) ||
      (result.reviewedBy && !attributed(result.reviewedBy)) ? "unexpected_model"
    : !apiVerified ? "incomplete_receipt"
    : null;
  return {
    valid: complete && !stop, partial: usable && result.partial && !stop, reviewed, initialDigest, stop,
    citations: citations.length, sourceMatches, calls, httpOk: receipts.filter(r => r.status === 200).length,
    verifiedCalls: verified.length, inputTokens: verified.reduce((n, r) => n + (r.inputTokens ?? 0), 0),
    outputTokens: verified.reduce((n, r) => n + (r.outputTokens ?? 0), 0),
  };
}

/** Preserve the transport diagnosis when a sent request also lacks a receipt.
 * Pre-send budget blocks must not be counted as provider failures. */
export function evaluationStop(requestStop: string | null, budgetStop?: string | null) {
  return budgetStop === "unresolved_receipt" ? requestStop ?? budgetStop : budgetStop ?? requestStop;
}

export function summarize(rows: ReturnType<typeof measure>[]) {
  const complete = rows.filter(r => r.valid).length, partial = rows.filter(r => r.partial).length;
  const sum = (key: "calls" | "httpOk" | "verifiedCalls" | "inputTokens" | "outputTokens" | "citations" | "sourceMatches") =>
    rows.reduce((n, r) => n + r[key], 0);
  return {
    attempted: rows.length, complete, partial, failed: rows.length - complete - partial,
    reviewed: rows.filter(r => r.reviewed).length,
    calls: sum("calls"), httpOk: sum("httpOk"), verifiedCalls: sum("verifiedCalls"),
    inputTokens: sum("inputTokens"), outputTokens: sum("outputTokens"),
    citations: sum("citations"), sourceMatches: sum("sourceMatches"),
  };
}
