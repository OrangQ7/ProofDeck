import type { VcRubricCriterion } from "./types.js";

// Deterministic, reproducible routing of Evidence to rubric dimensions/criteria.
// A module only sees Evidence routed to its dimension, so citations stay on-topic and
// coverage reflects whether the deal's materials actually address each criterion.
export const EVIDENCE_ROUTING_VERSION = "lexical-dimension-v1";
export const DEFAULT_EVIDENCE_PER_DIMENSION = 24;

const DIMENSION_TERMS: Record<string, string[]> = {
  team: ["founder", "co-founder", "cofounder", "ceo", "cto", "coo", "team", "hire", "hiring", "headcount", "employee", "engineer", "phd", "alumni", "创始人", "联合创始人", "团队", "招聘", "员工", "履历", "核心成员", "博士", "毕业于"],
  problem: ["problem", "pain", "workflow", "manual", "inefficien", "bottleneck", "struggle", "frustrat", "痛点", "问题", "工作流", "人工", "低效", "瓶颈", "刚需"],
  market: ["market", "tam", "sam", "som", "industry", "segment", "cagr", "addressable", "tailwind", "市场", "赛道", "行业", "渗透率", "复合增长"],
  product: ["product", "platform", "technology", "feature", "deploy", "launch", "architecture", "api", "integration", "roadmap", "prototype", "mvp", "产品", "平台", "技术", "功能", "部署", "上线", "架构", "迭代", "原型"],
  traction: ["arr", "mrr", "revenue", "retention", "churn", "customer", "client", "users", "growth", "cohort", "nrr", "gmv", "pilot", "contract", "logo", "dau", "mau", "bookings", "收入", "营收", "留存", "流失", "客户", "用户", "增长", "签约", "试点", "订单", "复购"],
  business_gtm: ["pricing", "price", "margin", "unit economics", "cac", "ltv", "payback", "sales", "channel", "pipeline", "go-to-market", "go to market", "gtm", "distribution", "partner", "acv", "subscription", "business model", "定价", "毛利", "单位经济", "获客", "销售", "渠道", "商业模式", "合作伙伴", "订阅"],
  competition_moat: ["competitor", "competition", "competitive", "alternative", "incumbent", "moat", "defensib", "patent", "network effect", "switching cost", "proprietary", "lock-in", "flywheel", "竞争", "竞品", "对手", "壁垒", "护城河", "专利", "替代", "网络效应", "独家", "数据飞轮", "飞轮", "闭环", "切换成本", "转换成本"],
  financing_deal: ["financing", "funding", "fundrais", "raise", "raising", "raised", "round", "valuation", "investor", "burn", "runway", "cap table", "pre-money", "post-money", "use of funds", "term sheet", "safe", "arr", "mrr", "revenue", "融资", "募资", "估值", "投资方", "投资人", "烧钱", "现金流", "股权结构", "资金用途", "轮次", "收入", "营收"],
};

// Keyed by the criterion suffix (`team.founder_market_fit` → `founder_market_fit`) so cloned rubric versions keep routing.
const CRITERION_TERMS: Record<string, string[]> = {
  founder_market_fit: ["background", "experience", "previously", "domain", "years at", "former", "背景", "经验", "曾任", "从业"],
  execution_capacity: ["hire", "hiring", "shipped", "delivered", "launched", "execution", "milestone", "headcount", "team", "执行", "交付", "里程碑", "招聘", "团队"],
  pain_severity: ["pain", "costly", "cost", "manual", "loss", "inefficien", "error", "痛点", "成本", "人工", "损失", "低效"],
  urgency: ["urgent", "deadline", "regulation", "mandate", "budget", "priority", "紧迫", "刚需", "预算", "政策", "监管"],
  market_size: ["tam", "sam", "som", "market size", "billion", "addressable", "规模", "市场空间", "亿"],
  market_timing: ["timing", "trend", "shift", "tailwind", "regulation", "adoption", "why now", "趋势", "窗口", "政策", "渗透"],
  product_quality: ["accuracy", "quality", "nps", "uptime", "latency", "reliab", "feedback", "satisfaction", "准确", "质量", "稳定", "反馈", "满意"],
  differentiation: ["differentiat", "unique", "unlike", "proprietary", "better than", "versus", "差异", "独特", "唯一", "领先"],
  growth: ["growth", "grew", "arr", "mrr", "revenue", "mom", "yoy", "increase", "增长", "收入", "营收", "同比", "环比"],
  retention: ["retention", "churn", "nrr", "renewal", "repeat", "cohort", "留存", "流失", "续约", "复购"],
  business_model: ["pricing", "price", "margin", "subscription", "unit economics", "acv", "ltv", "business model", "定价", "毛利", "订阅", "收费", "商业模式"],
  go_to_market: ["sales", "channel", "pipeline", "partner", "distribution", "cac", "gtm", "go-to-market", "inbound", "outbound", "销售", "渠道", "获客", "合作"],
  competitive_position: ["competitor", "competition", "competitive", "incumbent", "alternative", "market share", "竞争", "竞品", "对手", "份额"],
  defensibility: ["moat", "patent", "network effect", "switching cost", "proprietary", "lock-in", "defensib", "flywheel", "壁垒", "护城河", "专利", "网络效应", "数据飞轮", "飞轮", "闭环", "切换成本", "转换成本"],
  capital_efficiency: ["burn", "runway", "efficien", "cash", "spend", "payback", "arr", "mrr", "revenue", "烧钱", "现金", "跑道", "效率", "收入", "营收"],
  deal_attractiveness: ["valuation", "round", "terms", "pre-money", "post-money", "raise", "allocation", "估值", "轮次", "条款", "融资"],
};

// A Claim linked to the Evidence with a matching dimension is stronger signal than a keyword hit.
const CLAIM_DIMENSION_BOOST = 3;

export interface RoutableEvidence { id: string; quotedText: string; materialTitle: string; claimDimensionKeys: string[]; }
export interface RoutedEvidence<T extends RoutableEvidence> { item: T; relevance: number; relevantCriterionKeys: string[]; }

const patternCache = new Map<string, RegExp>();
function termPattern(term: string): RegExp {
  let pattern = patternCache.get(term);
  if (!pattern) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&").replace(/[\s-]+/gu, "[\\s-]+");
    // ASCII terms anchor at a word start (plurals/suffixes still match); short ones are whole words so "ip" ≠ "ipo".
    pattern = /^[\x20-\x7e]+$/u.test(term) ? new RegExp(term.length <= 3 ? `\\b${escaped}\\b` : `\\b${escaped}`, "iu") : new RegExp(escaped, "u");
    patternCache.set(term, pattern);
  }
  return pattern;
}
function hits(text: string, terms: RegExp[]): number {
  let count = 0;
  for (const term of terms) if (term.test(text)) count++;
  return count;
}
export function criterionSuffix(criterionKey: string): string { return criterionKey.slice(criterionKey.indexOf(".") + 1); }

function criterionTerms(criterion: VcRubricCriterion): string[] {
  const fromEvidenceSpec = criterion.requiredEvidence.flatMap((item) => item.split(/[_\s]+/u)).filter((token) => token.length > 3 && !["history", "overall", "level", "data"].includes(token));
  return [...(CRITERION_TERMS[criterionSuffix(criterion.criterionKey)] ?? []), ...fromEvidenceSpec];
}

export function routeEvidenceToDimension<T extends RoutableEvidence>(evidence: Iterable<T>, dimensionKey: string, criteria: readonly VcRubricCriterion[], limit = DEFAULT_EVIDENCE_PER_DIMENSION): Array<RoutedEvidence<T>> {
  return routeEvidenceToDimensions(evidence, new Map([[dimensionKey,criteria]]), limit).get(dimensionKey)!;
}

// Each dimension maintains its own bounded, stable shortlist. A document
// iterator is consumed exactly once, even for an eight-dimensional rubric.
export function routeEvidenceToDimensions<T extends RoutableEvidence>(
  evidence: Iterable<T>, dimensions: ReadonlyMap<string, readonly VcRubricCriterion[]>,
  limit = DEFAULT_EVIDENCE_PER_DIMENSION,
): Map<string, RoutedEvidence<T>[]> {
  const routers = Array.from(dimensions, ([key, criteria]) => makeRouter<T>(key, criteria, limit));
  let index = 0;
  for (const item of evidence) {
    const text = `${item.quotedText}\n${item.materialTitle}`;
    for (const router of routers) router.add(item, text, index);
    index++;
  }
  return new Map(routers.map(router => [router.key, router.finish()]));
}

function makeRouter<T extends RoutableEvidence>(dimensionKey:string, criteria:readonly VcRubricCriterion[], limit:number) {
  const dimensionTerms = (DIMENSION_TERMS[dimensionKey] ?? []).map(termPattern);
  const perCriterion = criteria.map(criterion => ({key:criterion.criterionKey, terms:criterionTerms(criterion).map(termPattern)}));
  const allKeys = perCriterion.map(c=>c.key);
  // Keep at most one small page of candidates and the leading matches. The
  // original input index resolves ties consistently across page boundaries.
  const routed: Array<RoutedEvidence<T> & {index:number}> = [];
  const trim = () => {
    routed.sort((left,right) => right.relevance-left.relevance || left.index-right.index);
    if (routed.length > limit) routed.length = limit;
  };
  function add(item:T, text:string, index:number) {
    let relevance = hits(text, dimensionTerms) + (item.claimDimensionKeys.includes(dimensionKey) ? CLAIM_DIMENSION_BOOST : 0);
    const specific:string[] = [];
    for (const {key,terms} of perCriterion) {
      const count = hits(item.quotedText, terms);
      if (count) specific.push(key);
      relevance += count;
    }
    if (relevance > 0) {
      routed.push({item,index,relevance,relevantCriterionKeys:specific.length ? specific : allKeys});
      if (routed.length >= limit + 256) trim();
    }
  }
  return {key:dimensionKey, add, finish() {
    trim();
    return routed.map(({item,relevance,relevantCriterionKeys})=>({item,relevance,relevantCriterionKeys:[...relevantCriterionKeys]}));
  }};
}
