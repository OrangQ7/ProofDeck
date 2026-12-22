/** Decode HTML entities that leak through from scraped web snippets (e.g. China&#x27;s). */
export function decodeEntities(input: string): string {
  if (!input || !input.includes("&")) return input;
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return named[code.toLowerCase()] ?? m;
  });
}

const TYPE_ZH: Record<string, string> = { note: "笔记", spreadsheet: "表格", pdf: "PDF", deck: "演示文稿", presentation: "演示文稿", document: "文档", image: "图片" };
const STATUS_ZH: Record<string, string> = { ready: "已解析", processing: "解析中", pending: "排队中", failed: "解析失败", error: "解析失败" };

/** Human label for a material row, e.g. "表格 · 已解析" or "第 2 版 · 笔记 · 已解析". */
export function materialMeta(version: number, type: string, status: string, zh: boolean): string {
  const parts = [
    version > 1 ? (zh ? `第 ${version} 版` : `v${version}`) : "",
    zh ? TYPE_ZH[type] ?? type : type,
    zh ? STATUS_ZH[status] ?? status : status,
  ].filter(Boolean);
  return parts.join(" · ");
}

const NON_PAGED = /\.(md|txt|csv)$/i;

/** "page:3" / "paragraph:2" / "6" -> a short human location; md/txt files have paragraphs, not pages. */
export function locationLabel(location: string | number | null | undefined, title?: string | null, zh = true): string {
  const loc = location == null ? "" : String(location).trim();
  if (!loc) return "";
  const typed = loc.match(/^(page|slide|paragraph|para|sheet|row|line)\s*[:#]?\s*(.+)$/i);
  const kind = typed ? typed[1].toLowerCase() : /^\d+$/.test(loc) ? (title && NON_PAGED.test(title) ? "paragraph" : "page") : "";
  const n = typed ? typed[2] : loc;
  if (kind === "page") return `p.${n}`;
  if (kind === "slide") return zh ? `第 ${n} 页幻灯片` : `slide ${n}`;
  if (kind === "paragraph" || kind === "para") return zh ? `第 ${n} 段` : `¶${n}`;
  if (kind === "sheet") return zh ? `工作表 ${n}` : `sheet ${n}`;
  if (kind === "row") return zh ? `第 ${n} 行` : `row ${n}`;
  if (kind === "line") return zh ? `第 ${n} 行` : `line ${n}`;
  if (/^https?:\/\//.test(loc)) { try { return new URL(loc).hostname; } catch { return loc; } }
  return loc;
}

/** "deck.md" + "6" -> "deck 第 6 段"; "deck.pdf" + "page:6" -> "deck p.6". */
export function sourceLabel(title: string | null | undefined, location: string | number | null | undefined, zh = true): string {
  const raw = String(title ?? "");
  const t = raw.replace(/\.(md|pdf|pptx?|xlsx?|docx?|csv|txt)$/i, "");
  const loc = locationLabel(location, raw, zh);
  if (!loc) return t;
  return /^p\./.test(loc) ? `${t} ${loc}` : `${t} · ${loc}`;
}

/** Clean a free-form citation string like "deck.md · 6" -> "deck p.6". */
export function cleanCitation(citation: string | null | undefined): string {
  return String(citation ?? "")
    .replace(/\.(pdf|pptx?)\s*·\s*(\d+)\b/gi, " p.$2")
    .replace(/\.(md|xlsx?|docx?|csv|txt)\s*·\s*(\d+)\b/gi, " · #$2")
    .replace(/\.(md|pdf|pptx?|xlsx?|docx?|csv|txt)\b/gi, "");
}

const DIMENSION_ZH: Record<string, string> = {
  team: "团队", market: "市场", product: "产品", problem: "痛点与需求", traction: "增长数据",
  business_gtm: "商业化与渠道", gtm: "商业化与渠道", competition_moat: "竞争与护城河", moat: "竞争与护城河",
  "financing & terms": "融资与条款", financing_terms: "融资与条款", financing_deal: "融资与条款", technology: "技术", unit_economics: "单位经济",
};
const DIMENSION_EN: Record<string, string> = {
  team: "Team", market: "Market", product: "Product", problem: "Problem", traction: "Traction",
  business_gtm: "Business & GTM", gtm: "Business & GTM", competition_moat: "Competition & Moat", moat: "Competition & Moat",
  "financing & terms": "Financing & Terms", financing_terms: "Financing & Terms", financing_deal: "Financing & Terms", technology: "Technology", unit_economics: "Unit Economics",
};
/** Readable name for a scoring dimension key such as "business_gtm". */
export function dimensionLabel(raw: string | null | undefined, zh: boolean): string {
  const key = String(raw ?? "").trim().toLowerCase();
  const hit = (zh ? DIMENSION_ZH : DIMENSION_EN)[key];
  if (hit) return hit;
  const t = String(raw ?? "").replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const METRIC_ZH: Record<string, string> = {
  customer_count: "客户数量", arr: "ARR", mrr: "MRR", revenue: "营业收入", net_income: "净利润", net_income_adjusted: "扣非净利润", net_income_parent: "归母净利润", net_income_standalone: "母公司净利润", revenue_standalone: "母公司营业收入", gross_margin: "毛利率",
  net_revenue_retention: "净留存率 (NRR)", nrr: "净留存率 (NRR)", grr: "毛留存率 (GRR)", cac: "获客成本 (CAC)", ltv: "客户生命周期价值 (LTV)",
  burn_rate: "月烧钱率", runway: "现金跑道", churn: "流失率", headcount: "员工人数", employees: "员工人数",
  valuation: "估值", pre_money: "投前估值", post_money: "投后估值", round_size: "本轮融资额", funding_raised: "融资金额",
};
/** "arr" -> "ARR", "gross_margin" -> "毛利率". */
export function metricLabel(key: string | null | undefined, zh = true): string {
  const k = String(key ?? "").toLowerCase();
  if (zh && METRIC_ZH[k]) return METRIC_ZH[k];
  if (k.length <= 4) return k.toUpperCase();
  const t = k.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

const GEO_ZH: Record<string, string> = {
  china: "中国",
  prc: "中国",
  "united states": "美国",
  usa: "美国",
  us: "美国",
  singapore: "新加坡",
  "hong kong": "中国香港",
  "southeast asia": "东南亚",
  uk: "英国",
  "united kingdom": "英国",
  europe: "欧洲",
  global: "全球",
};
export function geoLabel(geo: string | null | undefined, zh = true): string {
  const s = String(geo ?? "").trim();
  if (!s || !zh) return s;
  return GEO_ZH[s.toLowerCase()] ?? s;
}

const STAGE_ZH: Record<string, string> = {
  ipo: "已上市",
  public: "已上市",
  listed: "已上市",
  "late stage": "中后期",
  unknown: "待确认",
  unspecified: "待确认",
  unconfirmed: "待确认",
};
export function stageLabel(stage: string | null | undefined, zh = true): string {
  const s = String(stage ?? "").trim();
  if (!s) return zh ? "待确认" : "Unconfirmed";
  if (!zh) {
    if (s === "阶段未确认") return "Unconfirmed";
    if (s === "B 轮及以后") return "Series B or later";
    if (s === "已上市") return "Listed";
    return s;
  }
  return STAGE_ZH[s.toLowerCase()] ?? s;
}

const NOTE_TAG_ZH: Record<string, string> = {
  ic_note: "上会纪要",
  founder_read: "创始人观察",
  dd_finding: "尽调发现",
  risk_note: "风险备注",
  valuation_note: "估值备注",
  partner_note: "合伙人备注",
  general: "一般备注",
};
export function noteTagLabel(tag: string | null | undefined, zh = true): string {
  const s = String(tag ?? "").trim();
  if (!s) return zh ? "备注" : "Note";
  if (!zh) return s.replace(/_/g, " ");
  return NOTE_TAG_ZH[s.toLowerCase()] ?? s;
}

/** A title and public storage rights are not evidence of verification. */
export function evidenceLabel(ev: Pick<import("./api").EvidenceItem, "evidenceType" | "publicLead" | "disabledAt" | "disabledReason">, zh: boolean) {
  if (ev.disabledAt) return ev.disabledReason?.startsWith("superseded:") ? (zh ? "已被新版替代" : "Superseded") : (zh ? "已禁用" : "Disabled");
  if (ev.publicLead) return zh ? "公开线索（未核实）" : "Public lead (unverified)";
  if (ev.evidenceType === "verified_fact") return zh ? "已核实事实" : "Verified fact";
  if (ev.evidenceType === "external_evidence") return zh ? "外部资料（待核实）" : "External material (unverified)";
  if (ev.evidenceType === "analyst_note") return zh ? "分析师笔记" : "Analyst note";
  return zh ? "上传材料（待核实）" : "Uploaded material (unverified)";
}

/** True when a material title looks like an audited/public filing rather than a founder pitch deck. */
export function isPublicFilingTitle(title: string | null | undefined): boolean {
  return /年报|年度报告|半年报|季报|招股书|招股说明书|业绩公告|公开财报|财务报告|annual[\s_-]+report|annual[\s_-]+letter|10-?k\b|10-?q\b|20-?f\b|8-?k\b|6-?k\b|s-?1\b|ex-?99|prospectus|earnings[\s_-]+release|financial[\s_-]+results/i.test(String(title ?? ""));
}

/** Human-friendly CNY/USD amount: 9741000000 CNY -> "97.41 亿元" in zh. */
export function formatNativeMoney(amount: number, currency: string | null | undefined, zh = true): string {
  const cur = String(currency ?? "").toUpperCase();
  if (zh && (cur === "CNY" || cur === "RMB")) {
    const abs = Math.abs(amount);
    if (abs >= 1e8) return `${Number((amount / 1e8).toFixed(2))} 亿元`;
    if (abs >= 1e4) return `${Number((amount / 1e4).toFixed(1))} 万元`;
    return `${new Intl.NumberFormat("en-US").format(amount)} 元`;
  }
  const sym = cur === "USD" ? "$" : cur === "GBP" ? "£" : cur === "EUR" ? "€" : cur ? `${cur} ` : "";
  return `${sym}${compactNumber(amount)}`;
}

/** 100000000 -> "100M"; 1500000 -> "1.5M"; keeps small numbers as-is. */
export function compactNumber(n: number): string {
  const abs = Math.abs(n);
  const fmt = (v: number, suffix: string) => `${Number(v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2))}${suffix}`;
  if (abs >= 1e9) return fmt(n / 1e9, "B");
  if (abs >= 1e6) return fmt(n / 1e6, "M");
  if (abs >= 1e4) return fmt(n / 1e3, "K");
  return new Intl.NumberFormat("en-US").format(n);
}

/** "100,000,000 USD/year" -> "USD 100M/年"; "50.72 percent" -> "50.72%"; "0.45" style ratios are left alone. */
export function formatFigure(value: string | number | null | undefined, zh = true): string {
  if (value == null) return "—";
  if (typeof value === "number") return compactNumber(value);
  const s = String(value).trim();
  const pct = s.match(/^(-?[\d,]+(?:\.\d+)?)\s*(?:percent|%)$/i);
  if (pct) return `${pct[1]}%`;
  const cnt = s.match(/^(-?[\d,]+(?:\.\d+)?)\s*count$/i);
  if (cnt) return cnt[1]!;
  const m = s.match(/^(-?[\d,]+(?:\.\d+)?)\s*(USD|CNY|RMB|GBP|EUR|SGD|HKD|JPY)?\s*(\/\s*(year|yr|month|mo))?\s*(.*)$/i);
  if (!m) return s;
  const num = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(num)) return s;
  const cur = m[2]?.toUpperCase();
  const per = m[4] ? (/^y/i.test(m[4]) ? (zh ? "/年" : "/yr") : (zh ? "/月" : "/mo")) : "";
  if (zh && (cur === "CNY" || cur === "RMB") && Math.abs(num) >= 1e8 && !m[5]) {
    return `${Number((num / 1e8).toFixed(2))} 亿元${per}`;
  }
  if (zh && (cur === "CNY" || cur === "RMB") && Math.abs(num) >= 1e4 && !m[5]) {
    return `${Number((num / 1e4).toFixed(1))} 万元${per}`;
  }
  return `${cur ? `${cur} ` : ""}${compactNumber(num)}${per}${m[5] ? ` ${m[5]}` : ""}`.trim();
}

/** From a long passage, keep the sentence or bullet that carries the cited figure. */
export function focusQuote(quote: string | null | undefined, hint?: string | number | null, max = 160): string {
  const q = decodeEntities(String(quote ?? "")).replace(/\s+/g, " ").trim();
  if (q.length <= max) return q;
  const parts = q.split(/(?<=[。；;!?！？])\s*|\s+-\s+|(?<=\.)\s+(?=[A-Z])/).map((p) => p.trim()).filter(Boolean);
  const h = hint == null ? "" : String(hint);
  const digits = h.replace(/[^\d.]/g, "");
  const n = Number(digits);
  const needles = [h.trim()];
  if (Number.isFinite(n) && n > 0) {
    needles.push(compactNumber(n), String(n), new Intl.NumberFormat("en-US").format(n));
    if (n >= 1e6) needles.push(`${Number((n / 1e6).toFixed(1))}M`, `${Math.round(n / 1e6)}M`);
    if (n >= 1e8) needles.push(`${Number((n / 1e8).toFixed(2))} 亿`, `${Number((n / 1e8).toFixed(2))}亿`);
  }
  const hit = parts.find((p) => needles.some((x) => x && p.includes(x)));
  const pick = hit ?? q;
  return pick.length > max ? `${pick.slice(0, max)}…` : pick;
}

const CRITERION_ZH: Record<string, string> = {
  "business model": "商业模式",
  "go-to-market repeatability": "获客与渠道可复制性",
  "competitive position": "竞争地位",
  defensibility: "护城河与壁垒",
  "capital efficiency": "资本效率",
  "deal attractiveness": "交易吸引力",
  "addressable market": "可服务市场规模",
  "market timing": "市场时机",
  "problem severity": "痛点强度",
  "customer urgency": "客户紧迫度",
  "product differentiation": "产品差异化",
  "product quality": "产品质量",
  "execution capacity": "团队执行力",
  "founder–market fit": "创始人与市场匹配度",
  "founder-market fit": "创始人与市场匹配度",
  growth: "增长动能",
  "retention and usage": "留存与活跃度",
};

const EVIDENCE_NEED_ZH: Record<string, string> = {
  founder_background: "创始人履历",
  industry_experience: "行业深耕经验",
  domain_experience: "领域经验",
  prior_execution: "过往交付业绩",
  prior_deliveries: "过往交付记录",
  hiring_plan: "招聘计划",
  team_completeness: "核心团队完整度",
  customer_pain: "客户痛点访谈",
  customer_quotes: "标杆客户反馈",
  customer_interviews: "客户访谈纪要",
  workflow_evidence: "客户业务流证据",
  paying_willingness: "付费意愿证据",
  budget_owner: "预算决策链",
  market_sizing: "市场规模测算",
  bottom_up_sizing: "自下而上市场测算",
  tam_sam_som: "TAM/SAM/SOM 口径",
  timing_catalyst: "行业催化因素",
  regulatory_or_technology_driver: "政策或技术驱动因素",
  product_demo: "产品演示/试用",
  architecture: "技术架构与路线图",
  benchmarks: "性能评测对比",
  ip_moat: "专利与知识产权",
  switching_cost: "客户转换成本",
  data_flywheel: "数据飞轮与壁垒",
  revenue_history: "历史营收明细",
  arr_mrr: "分月 ARR/MRR 明细",
  cohort_retention: "分月留存 (Cohort)",
  nrr_churn: "净留存与流失率",
  unit_economics: "单客经济模型",
  gross_margin: "毛利率与成本拆分",
  sales_pipeline: "销售漏斗与订单",
  gtm_channels: "获客渠道与效率",
  competitor_map: "竞品对比矩阵",
  win_loss: "赢单/丢单复盘",
  burn_runway: "现金消耗与跑道",
  cash_balance: "账面现金余额",
  valuation_comps: "估值与可比公司",
  cap_table: "股权结构表",
  term_sheet: "投资条款清单",
  team_composition: "核心团队构成",
  execution_history: "历史执行与交付记录",
  customer_problem: "客户核心痛点",
  workflow_cost: "业务流程与替代成本",
  buying_trigger: "采购触发因素",
  customer_interview: "客户访谈记录",
  market_size: "市场规模数据",
  market_methodology: "市场测算方法论",
  deployment_evidence: "产品部署与落地案例",
  product_comparison: "竞品功能对比",
  technical_evidence: "技术能力与专利证明",
  arr_or_revenue: "ARR 或营业收入明细",
  growth_period: "增长统计周期与同比",
  customer_usage: "客户使用频次与留存",
  pricing: "定价策略与客单价",
  channel_mix: "获客与销售渠道占比",
  moat_evidence: "壁垒与护城河依据",
  burn: "月度现金消耗",
  runway: "现金跑道预测",
  round_terms: "本轮融资条款",
  use_of_funds: "募集资金用途规划",
};

export function evidenceNeedLabel(key: string, zh: boolean): string {
  const clean = key.trim();
  if (!zh) return clean.replace(/_/g, " ");
  return EVIDENCE_NEED_ZH[clean.toLowerCase()] ?? (/^[a-z0-9_]+$/i.test(clean) ? clean.replace(/_/g, " ") : clean);
}
/** Rubric criterion name in the reader's language. */
export function criterionLabel(label: string | null | undefined, zh = true): string {
  const t = String(label ?? "");
  return zh ? CRITERION_ZH[t.trim().toLowerCase()] ?? t : t;
}

/** Shorten the engine's boilerplate rationales; returns clean localized copy. */
export function rationaleLabel(text: string | null | undefined, zh = true): string {
  const t = String(text ?? "").trim();
  const off = t.match(/^Offline heuristic \(not an AI assessment\) based on (\d+) routed Evidence item\(s\)/i);
  if (off) {
    return zh
      ? `已定位 ${off[1]} 条相关原文，离线规则暂按中性 2/4 计；点击下方出处核对原文。`
      : `Matched ${off[1]} routed evidence item(s); scored neutral 2/4 under offline rule.`;
  }
  if (zh && /^Unknown: insufficient information/i.test(t)) return "当前材料不足，待补充相关依据。";
  if (/^Unknown: no admissible Evidence/i.test(t)) {
    return zh ? "现有材料未披露该项，建议在尽调补件中索取一手依据。" : "Not disclosed in current materials; request primary evidence in DD.";
  }
  return t;
}
