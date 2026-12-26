import { sample } from "./sample";
import type { AnalystResult, CompanyWorkspace } from "./api";

type Snapshot = { dealId: string, routes: Record<string, any> };
let active: Promise<Snapshot> | undefined;

async function loadCase(): Promise<Snapshot> {
  const res = await fetch(sample === "uk" ? "/cases/uk.json" : "/cases/cn.json", { cache: "no-cache" });
  if (!res.ok) throw new Error("Sample unavailable");
  const data: Snapshot = await res.json();
  if (!data.dealId || data.routes?.["/v1/vc/dashboard"]?.items[0]?.id !== data.dealId) {
    throw new Error("Invalid sample");
  }
  return data;
}

// Rank real passages in the two example documents. No generated answers or network calls.
export function localSearch(ws: CompanyWorkspace, mode: string, question: string): AnalystResult {
  const eligible = ws.evidence.filter(e => !e.disabledAt && e.aiProcessingAllowed);
  const byMode: Record<string, string> = {
    crosscheck: "ARR contracts 合同 订阅",
    thesis: "software subscriptions software monthly growth retention 客户 产品 留存",
    challenge: "contract exclude pending unmatched missing 尚未 待核对 合同",
  };
  const query = (byMode[mode] ?? question).toLowerCase().slice(0, 400);
  const tokens = new Set(query.match(/[a-z0-9]{2,}|[\u3400-\u9fff]{2}/g) ?? []);
  const synonyms = [["合同","contracts","signed"],["订阅","subscription"],["客户","customers"],
    ["收入","revenue","arr"],["经常性","arr","mrr"],["融资","raise","funding"],["估值","valuation","pre-money"]];
  for (const group of synonyms) if (group.some(t => query.includes(t))) group.forEach(t => tokens.add(t));
  const terms = [...tokens].filter(t => !/^(and|the|why|for|are|what|is|or|to|how|of|in|it)$/.test(t));
  const matches = eligible.map(e => {
    const line = e.quotedText.toLowerCase();
    return { e, score: terms.filter(word => line.includes(word)).length };
  }).filter(hit => hit.score > 0).sort((a,b) => b.score - a.score).slice(0,8).map(({e}) =>
    ({evidenceId:e.id, title:e.materialTitle, locationType:e.locationType, location:e.locationValue, quote:e.quotedText}));
  return { engine:"local", files:new Set(eligible.map(e => e.materialId)).size, total:eligible.length,
    tools:[], conflicts:ws.conflicts.length, reviewed:eligible.length, findings:[], matches, terms:null,
    reason:matches.length ? "local_matches" : "no_matches" };
}

// Only the bundled, fictional dataset is writable, and only in this tab until reload.
export async function siteRequest<T>(path:string, init?:RequestInit): Promise<T> {
  return caseRequest<T>(await (active ??= loadCase()), path, init);
}

export async function caseRequest<T>(snapshot:Snapshot, path:string, init?:RequestInit): Promise<T> {
  const { dealId, routes } = snapshot;
  const method = init?.method || "GET";
  const base = "/v1/vc/deals/" + dealId;
  if (method === "POST" && path === "/v1/demo/open") return { dealId } as T;
  if (method === "GET" && Object.hasOwn(routes, path)) return structuredClone(routes[path]);
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  const ws = routes[base + "/workspace"];
  if (method === "POST" && path === base + "/analysis") return localSearch(ws,body.mode,body.question) as T;
  if (method === "POST" && path === base + "/notes" && body.text?.trim()) {
    const note = { ...body, id:crypto.randomUUID(), createdAt:new Date().toISOString() };
    routes[path].items.unshift(note);
    return structuredClone(note);
  }
  if (method === "PATCH" && path === base + "/owner") {
    ws.deal.owner = routes["/v1/vc/dashboard"].items[0].owner = body.owner;
    routes[base + "/dd-workflow"].dealOwner = body.owner;
    return { dealId, owner:body.owner } as T;
  }
  if (method !== "GET") {
    const { reviewUpdate } = await import("./public-review");
    let result = reviewUpdate(routes, path, method, body, dealId);
    if (result === undefined && method === "PUT") {
      const { financeUpdate } = await import("./public-finance");
      result = financeUpdate(routes, path, method, body, dealId);
    }
    if (result !== undefined) return structuredClone(result) as T;
  }
  throw new Error(typeof document !== "undefined" && document.documentElement.lang.startsWith("zh")
    ? "请检查输入，或在完整版中完成此操作。" : "Check your entries or use the full workspace for this action.");
}
