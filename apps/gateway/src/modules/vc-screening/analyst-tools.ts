import { extractAllClaimFields } from "./claim-service.js";
import type { VcClaimConflict, VcEvidenceItem } from "./types.js";
import { draftCandidates } from "./valuation-draft-service.js";
import { mixedActiveRounds, includesSecondary } from "./transaction-terms.js";
import { buildDefaultValuationInput, evaluateValuationModel } from "./valuation-engine.js";

export type ReviewMode = "thesis" | "crosscheck" | "challenge" | "ask";
const themes = [
  /收入|营收|销售额|revenue|sales|\barr\b|\bmrr\b/i,
  /付费|客户|订单|留存|customer|contract|retention|orders?/i,
  /现金|负债|亏损|cash|debt|loss|going concern/i,
  /毛利|成本|交付|margin|cost|implementation/i,
  /估值|融资|募资|股比|valuation|offering|raise|pre.money|ownership/i,
  /竞品|竞争|专利|技术|产品|competit|patent|product|technology/i,
  /依赖|风险|关联方|risk|dependen|related part/i,
];
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ");

// Browser printouts can append a local file path and print timestamp to each
// page. Remove them before chunking so neither search nor tool inputs see them.
function stripPrintFooter(text: string) {
  return text.replace(/file:\s*\/{2,}[^\r\n]*/gi, "")
    .replace(/\b\d{4}[\/-]\d{1,2}[\/-]\d{1,2}\s+\d{1,2}:\d{2}(?::\d{2})?\s+Document[ \t]*(?=\r?$)/gim, "")
    .trim();
}
export const endsInNegation=/(?:尚未|并未|从未|未曾|没有|不曾|并非|不能|未能|无法|\b(?:not|never|no)(?: yet)?(?: been)?)\s*$/i;
export function passages(evidence: VcEvidenceItem[]) {
  const eligible=evidence.filter(e => e.aiProcessingAllowed && !e.disabledAt && !e.publicLead && e.quotedText.trim());
  // A PDF can break a sentence at "has not" even before long-text chunking.
  // Carry only an identifier. Never splice text from another page or version.
  const boundary=(e:VcEvidenceItem,index:number)=>JSON.stringify([e.materialId,e.sourceVersionId,e.locationValue,index]);
  const negatives=new Map<string,string>();
  for(const e of eligible)if(e.locationType==="page" && e.blockIndex!=null && endsInNegation.test(e.quotedText))
    negatives.set(boundary(e,e.blockIndex),e.id);
  return eligible
    .flatMap(e => {
      const quotedText = stripPrintFooter(e.quotedText);
      const item = quotedText === e.quotedText ? e : { ...e, quotedText };
      const text = quotedText.replace(/\s+/g, " ");
      const parts = [];
      for (let i = 0; i < text.length; i += 1250) {
        const previous=i===0 && negatives.size && e.locationType==="page" && e.blockIndex!=null
          ? negatives.get(boundary(e,e.blockIndex-1)) : undefined;
        parts.push({ item, text: text.slice(i, i + 1400), offset:i, ...(previous?{previousNegation:previous}:{}) });
        if (i + 1400 >= text.length) break;
      }
      return parts;
    }).map((p, i) => ({ ...p, ref: "E" + (i + 1) }));
}
export type Passage = ReturnType<typeof passages>[number];

const disclaimer = /forward.looking statements?|safe harbor|preliminary interest|solely to provide|no assurance|no guarantee|loss howsoever|make no representation|take no responsibility|disclaim any liability|high degree of risk|investment recommendations|前瞻性陈述|免责声明|不承担任何责任/i;
const isPageNumber = /^(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d+)?$|^第\s*\d+\s*页$/i;
const isPrintNoise = /^(?:ex(?:hibit)?-?\s*99\.\d+|[\w.-]+\.(?:jpg|png|gif)$|table of contents$|目录$)/i;
const numericFact = /(?:[$€£¥]|RMB|USD)\s*\(?\d|\d\s*[%万亿]|\d+ (?:customers|users|clients|orders|units|shares|employees)\b|\b(?:revenues?|ARR|MRR|income|loss|cash)\s*[:=]?\s*\(?\d/i;

// Some scanned PDFs expose just a cover or a legal disclaimer to the text parser.
// Keep them in the evidence drawer, but don't count them as a second business source.
export function thinPdfs(pool: Passage[]) {
  const docs = new Map<string, Passage[]>();
  for (const p of pool) {
    if (p.item.locationType !== "page" || !/\.pdf$/i.test(p.item.materialTitle)) continue;
    const rows = docs.get(p.item.materialId) ?? [];
    rows.push(p);
    docs.set(p.item.materialId, rows);
  }
  const thin = new Map<string, string>();
  for (const [id, rows] of docs) {
    // A scan may have readable text only on page 3 or later. Page numbers
    // and repeated headers are not evidence of document coverage.
    const lines = [...new Set(rows.map(p => p.text).filter(t => !isPageNumber.test(t) && !isPrintNoise.test(t)))];
    const text = lines.join(" ");
    if (text.length > 5000 || numericFact.test(text)) continue;
    const cover = text.length < 210 && /financial statements|pitch deck|财务报表|商业计划书/i.test(text);
    const title = text.length < 65 && (/^[A-Z][\w.-]*(?:\s+[A-Z][\w.-]*){0,5}$/.test(text) || /^disclosures?(?: only)?\b/i.test(text));
    const substantive = lines.some(t => !disclaimer.test(t) &&
      /no revenue|incurred losses|going concern|plans? to (?:sell|charge)|paying customers|尚无收入|持续经营|付费客户/i.test(t));
    if (!substantive && (!text || cover || title || disclaimer.test(text))) {
      thin.set(id, rows[0]!.item.materialTitle);
    }
  }
  return thin;
}

const cashMetric = /operating cash flow|free cash flow|net cash .{0,30}(?:operating|financing) activities|cash reserves?|cash at end of period|经营活动.*现金|自由现金流|现金储备/i;
const headline = /revenues?|sales|margin|net income|shipments|customers|granted|RSUs?|营收|收入|毛利|净利|出货|授予|客户/i;
const period = /(?:quarter|months?|year|period).{0,50}(?:ended|20\d\d)|(?:as of|through|ended) .{0,24}20\d\d|20\d\d年.{0,12}(?:季度|月|报告期)/i;
const columnHeader = /^(?:\(?in (?:thousands|millions|billions)|(?:20\d\d\s*){2,}|单位[:：])|(?:months?|years?) ended|period from inception/i;

// Map common bilingual diligence terms to the metric, not just to a broad
// business theme (e.g. funding cash flows are not free cash flow).
const metrics = [
  /净留存|净收入留存|\b(?:nrr|dbnr|dbnrr)\b|net (?:revenue )?retention/i,
  /客户(?:数量|数|总数)|客户有多少|多少(?:家|个)?客户|customers? (?:with|count)|number of customers/i,
  /(?:模块|模组)?采用率|渗透率|adoption rate/i,
  /订阅收入|订阅营收|subscription revenues?/i,
  /(?:净新增|新增|净增)\s*(?:arr|年度经常性收入)|net new arr\b/i,
  /期末\s*(?:arr|年度经常性收入)|ending arr\b/i,
  /净收入(?!留存)|净营收|net revenues?(?! retention)/i,
  /(?<!净|订阅|广告|经常性)(?:总?收入|总?营收)|(?:total |recognized? .{0,22})revenues?/i,
  /营业利润率|经营利润率|operating margin/i,
  /(?:汽车|车辆|整车|卖车)毛利率|vehicle margin/i,
  /(?<!车|辆)毛利率|gross margin/i,
  /净利润|净亏损|净利(?:润|额)?|net (?:income|loss|profit)\b/i,
  /自由现金流|free cash flow|\bfcf\b/i,
  /经营(?:活动)?(?:净)?现金流|经营活动.*现金|operating cash flow|cash flow from operations|net cash .{0,30}operating activities|\bocf\b/i,
  /筹资(?:活动)?现金流|融资现金流|financing cash flow|net cash .{0,30}financing activities/i,
  /现金储备|现金及现金等价物|cash reserves?|cash and cash equivalents/i,
  /股东(?:贷款|借款)|(?:shareholder|stockholder) loans?/i,
  /债转股|债务豁免|借款.{0,8}结清|loans? (?:forgiven|settled|converted)/i,
  /退税|tax refunds?/i,
  /重组费用|重组开支|restructuring charges?/i,
  /持续经营|going concern|substantial doubt/i,
  /广告(?:收入|业务|营收|变现)|(?:charge|pay) for .{0,20}advertising|advertising revenue/i,
  /(?:授予|获授|受授|激励对象)|\b(?:grantees?|granted|RSUs?)\b/i,
  /激光雷达|\blidar\b/i,
  /执行器|actuation module/i,
  /出货量|shipments?/i,
  /交付量|deliveries\b/i,
  /零售(?:店|门店)|门店|retail stores?/i,
];
const stopWords = new Set("the which what was were are have has did for of on in as an is and how many much each this period quarter between compare its it to from with there".split(" "));
const definition = /如何计算|怎么计算|定义|口径|排除|calculated|defined|excluding|excludes?|definition/i;
const guidance = /预测|预计|预期|指引|forecast|guidance|outlook|expects? to/i;
const measured = /[€£¥$]\s*\(?\d|(?:rmb|usd)\s*\d|\d[\d,.]*\s*(?:\)?%|万|亿|人|台|辆|家|units|employees|customers|vehicles|stores|million|billion)|\d,\d{3}\b/i;

/** Show the matching clause in a long paragraph. Keep the quote contiguous so
 * the drawer can highlight exactly what the user saw in the search results. */
export function matchingQuote(text:string, question:string, limit=185) {
  if (text.length<=limit || !question) return text.slice(0,limit);
  const offsets=metrics.filter(re=>re.test(question)).map(re=>text.search(re)).filter(i=>i>=0);
  if (!offsets.length) {
    for (const token of question.toLowerCase().match(/[a-z0-9]{3,}|[\u3400-\u9fff]{2,}/gu) ?? []) {
      if (stopWords.has(token)) continue;
      const i=text.toLowerCase().indexOf(token);
      if (i>=0) offsets.push(i);
    }
  }
  if (!offsets.length) return text.slice(0,limit);
  const start=Math.max(0,Math.min(Math.min(...offsets)-48,text.length-limit));
  return text.slice(start,start+limit).trim();
}

export function search(pool: Passage[], query: string, count: number, balance = false, mode: ReviewMode = "ask") {
  const tokens = [...new Set(normalize(query).match(/[a-z0-9.%]{2,}|[\u3400-\u9fff]{2,}/g) ?? [])]
    .filter(t => !stopWords.has(t))
    .flatMap(t => /^[\u3400-\u9fff]{3,}$/.test(t) ? Array.from(t.slice(1), (_, i) => t.slice(i, i + 2)) : [t]).slice(0, 60);
  const intents = query ? metrics.filter(re => re.test(query)).slice(0, 30) : [];
  const relevant = query && !intents.length ? themes.filter(re => re.test(query)) : [];
  const wantDefinition = definition.test(query);
  const wantGuidance = guidance.test(query);
  const wantBridge = /调节|调整项|对账|勾稽|调增|调减|reconcil|adjustments?|bridge/i.test(query);
  const ranked = pool.map(p => {
    const raw = tokens.length ? normalize(p.text) : p.text;
    let matches = 0, coverage = 0;
    for (const token of tokens) if (raw.includes(token)) matches++;
    for (let i=0;i<intents.length;i++) if (intents[i]!.test(raw)) coverage |= 1 << i;
    const firstPage = p.item.locationType === "page" && p.item.locationValue === "1";
    const data = /\d/.test(raw);
    const noise = isPrintNoise.test(raw) || isPageNumber.test(raw) || disclaimer.test(raw);
    let score = matches * (intents.length ? 1.7 : 5);
    if (intents.length) {
      if (coverage) score += 9 + (measured.test(raw) ? 4 : data ? 1 : 0)
        + (firstPage && data ? 1 : 0) + (coverage & (coverage-1) ? 2 : 0)
        + (wantDefinition && definition.test(raw) ? 8 : 0)
        + (guidance.test(raw) ? (wantGuidance ? 6 : -4) : 0)
        - (/per (?:share|ADS)|每股/i.test(raw) && !/per (?:share|ADS)|每股/i.test(query) ? 5 : 0);
    } else {
      for (const re of relevant) if (re.test(raw)) score += 3;
      for (const re of themes) if (re.test(raw)) score += .3;
    }
    score += (/\d[%.,]|\$\d/.test(raw) ? .2 : 0) +
      (/going concern|substantial doubt|持续经营|no revenue|尚无收入|defaulted|净亏损|net loss|cash and cash equivalents/i.test(raw) ? .8 : 0) +
      (firstPage && data && headline.test(raw) ? 2.1 : 0) +
      (cashMetric.test(raw) && data ? (firstPage ? 3 : 2) : 0) +
      (/plans? to (?:sell|charge)|generate revenue|one.time income|one.off gain|非经常性收益|收入来源/i.test(raw) ? 2 : 0) +
      (/recognized? .{0,10}\d.{0,15} revenue|^.{0,3}net income (?:was|of)|^.{0,3}(?:total|net) revenue/i.test(raw) ? 1.7 : 0) -
      (noise ? 12 : 0);
    return { p, score, noise, coverage };
  }).sort((a, b) => b.score - a.score);
  // Reserve one strong hit per metric before repeated rows for the same metric.
  // For broad tasks prefer an observable mechanism, risk or reconciliation.
  const focus: typeof ranked = [];
  let covered = 0;
  for (const hit of ranked) {
    if (hit.noise || !(hit.coverage & ~covered)) continue;
    focus.push(hit);
    covered |= hit.coverage;
  }
  // A reconciliation often spans successive releases. Surface the matched
  // adjustment in both before filling the list with recurring headline totals.
  if (wantBridge && !balance && intents.length) {
    const groups=new Map<string,Set<string>>();
    for(const hit of ranked){
      if(!hit.coverage||hit.noise||hit.p.item.locationType!=="page"||!measured.test(hit.p.text))continue;
      const label=hit.p.text.match(/^(?:(?:less|add|plus|minus|deduct)\s*:|(?:加|减|扣除)[：:])\s*([^\d$£€¥(]{3,120})/i);
      if(!label)continue;
      const key=normalize(label[1]!).trim();
      const versions=groups.get(key)??new Set<string>();
      if(!versions.has(hit.p.item.sourceVersionId)&&versions.size<2)focus.push(hit);
      versions.add(hit.p.item.sourceVersionId);
      groups.set(key,versions);
    }
  }
  if (balance) {
    const first: typeof ranked = [], diverse: typeof ranked = [];
    const seen = new Set<string>(), pages = new Set<string>();
    for (const hit of ranked) {
      if (hit.noise && hit.score <= 0) continue;
      const id = hit.p.item.materialId;
      if (!seen.has(id)) { first.push(hit); seen.add(id); }
      const key = id + ":" + hit.p.item.locationValue;
      if (!pages.has(key)) { pages.add(key); diverse.push(hit); }
    }
    for (const re of reviewTopics[mode]) {
      const hit = ranked.find(h=>!h.noise && re.test(h.p.text));
      if (hit) focus.push(hit);
    }
    return [...new Set([...first,...focus,...ranked.slice(0,8),...diverse])].filter(r => !r.noise || r.score > 0).slice(0, count).map(r => r.p);
  }
  return (focus.length ? [...new Set([...focus,...ranked])] : ranked).slice(0, count).map(r => r.p);
}
// The PDF parser can split a sentence into multiple blocks. Keep every adjacent
// block's own ID for citation validation rather than attaching it to the hit.
export function withContext(pool: Passage[], hits: Passage[]) {
  const expanded = new Set(hits);
  const pages = new Map<string, Passage[]>();
  const front = new Set<string>();
  const key = (p: Passage) => p.item.sourceVersionId + ":" + p.item.locationValue;
  for (const p of pool) {
    if (p.item.locationType !== "page") continue;
    const page = pages.get(key(p)) ?? [];
    page.push(p);
    pages.set(key(p), page);
    if (p.item.locationValue === "1" && front.size < 8) front.add(key(p));
  }
  // Even a narrow question can concern more than one reporting period. Keep
  // each report's headline and date alongside the query-specific matches.
  for (const k of front) {
    const rows = pages.get(k)!;
    const opening = rows.filter(p => p.text.length >= 6 && p.text.length <= 450 &&
      !disclaimer.test(p.text) && !isPrintNoise.test(p.text));
    for (const p of opening.slice(0, 8)) expanded.add(p);
    for (const p of opening.filter(p => (numericFact.test(p.text) && headline.test(p.text)) ||
      (cashMetric.test(p.text) && /\d/.test(p.text)) || period.test(p.text)).slice(0, 9)) expanded.add(p);
  }
  // Financial tables often put period, units, and adjustment rows beyond the
  // immediate neighbors. Preserve their separate IDs and the original order.
  for (const pageKey of new Set(hits.filter(p => p.item.locationType === "page").map(key))) {
    const rows = pages.get(pageKey)!;
    const firstPage = rows[0]!.item.locationValue === "1";
    const bridge = rows.length <= 24 && rows.some(p => /reconciliation .{0,80}cash flow/i.test(p.text));
    const anchors = rows.filter(p => !isPrintNoise.test(p.text) && !disclaimer.test(p.text) && p.text.length <= 450 &&
      (bridge || columnHeader.test(p.text) || (firstPage && (period.test(p.text) || (numericFact.test(p.text) && headline.test(p.text)))) ||
       (cashMetric.test(p.text) && (/\d/.test(p.text) || /represents|end of period/i.test(p.text)))));
    for (const p of anchors.slice(0, bridge ? 24 : 8)) expanded.add(p);
  }
  const byRef = new Map(pool.map((p, i) => [p.ref, i]));
  for (const hit of hits) {
    if (hit.item.locationType !== "page" || hit.text.length > 380) continue;
    const index = byRef.get(hit.ref);
    if (index == null) continue;
    for (const delta of [-1, 1, 2]) {
      const p = pool[index + delta];
      if (p && p.item.sourceVersionId === hit.item.sourceVersionId && p.item.locationValue === hit.item.locationValue &&
        p.text.length <= 450 && !isPrintNoise.test(p.text) && !disclaimer.test(p.text)) expanded.add(p);
    }
  }
  // A cash inflow and an ending debt balance tell different stories. Retrieve
  // non-cash settlement notes and the management discussion behind margin changes.
  const context = Array.from(expanded,p=>p.text).join("\n");
  const funding = /shareholder loans?|loan proceeds|borrowings|no debt|股东借款|无债务/i.test(context);
  const margins = /gross margin|vehicle margin|毛利率/i.test(context);
  if (funding || margins) {
    let budget = 18;
    for (const [i,p] of pool.entries()) {
      if (budget <= 0) break;
      if (p.item.locationType !== "page" || p.text.length > 450) continue;
      const note = funding && /(?:shareholder|stockholder|related.party) loans?|loans? (?:forgiven|settled|converted)|债转股|债务豁免|股东借款/i.test(p.text);
      const driver = margins && /lower.margin|product mix|margin.{0,42}(?:attributable|due to|driven)|产品组合|产品结构/i.test(p.text);
      if (!note && !driver) continue;
      for (const offset of (note ? [0] : [0,-1,1])) {
        const row = pool[i+offset];
        if (row && key(row)===key(p) && row.text.length <= 450 && !expanded.has(row) && budget > 0) {
          expanded.add(row);
          budget--;
        }
      }
    }
  }
  return pool.filter(p => expanded.has(p));
}

// Review tasks have different evidence needs even when the user supplies no
// free-text question. Keep the normal company overview and reserve some of the
// retrieval slots for the mechanism, the downside or the scope of a comparison.
const reviewTopics = {
  thesis: [
    /plans? to (?:sell|charge)|generate revenue|business model|subscription revenue|收入来源|商业模式|收费方式/i,
    /adoption rates?|retention rate|repeat purchase|unit economics|留存率|复购|单位经济/i,
    /driven by|attributable to (?:higher|increased)|demand for|主要受益|主要由于|增长驱动/i,
  ],
  challenge: [
    /going concern|substantial doubt|no revenue|material weakness|持续经营|尚无收入|重大缺陷/i,
    /customer concentration|after the expiration|dependence on|客户集中|客户流失|到期未续/i,
    /contraction.{0,12}churn|customer churn|续费下滑|客户流失率/i,
    /cash burn|cash used (?:in|by) operating|need additional|impairment|decrease in (?:gross|vehicle) margin|net loss was|资金缺口|资金需求|减值/i,
  ],
  crosscheck: [
    /recognized? .{0,15} revenue|no revenue|revenue recognition|收入确认|尚无收入/i,
    /shareholder loans?|no debt|financing activities|股东借款|无债务|筹资活动/i,
    /outlook|guidance|grantees|plan is to raise|预计|业绩指引|授予对象|拟融资/i,
  ],
  ask: [],
};
const earnings = /operating (?:income|loss|profit|margin)|from operations|net (?:income|loss)|profitability|利润|盈利|净利|亏损/i;
const unusual = /one[- ](?:off|time) (?:gain|income|expense|charge)|一次性(?:收益|费用|损失)|非经常性损益/i;
const marginDriver = /lower.margin|margin.{0,42}(?:attributable|due to|driven)|毛利率.{0,35}(?:原因|影响|由于)/i;
const netResult = /^.{0,3}(?:quarterly )?net (?:income|loss) (?:of|was)|(?:当季|本季|当期)?净(?:利润|亏损)(?:为|达)/i;
const operatingRow = /^(?:GAAP )?(?:(?:income|loss|profit) from operations|operating (?:income|loss|profit)|营业利润|经营(?:亏损|利润)).{0,30}\d/i;
const adjustedRow = /^(?:non[- ]?GAAP (?:income|loss|profit) from operations|(?:income|loss|profit) from operations on non[- ]?GAAP|(?:non[- ]?GAAP|adjusted) operating (?:income|loss|profit)|经调整(?:经营|营业)(?:亏损|利润))/i;
const unitRow = /\bin (?:thousands|millions|billions)\b|单位[:：]|^(?:(?:RMB|US\$|USD|CNY|HK\$)\s*)+$/i;

// A full operating reconciliation distinguishes a company-wide adjustment
// from the identically named adjustment under an individual department.
function operatingBridge(rows: Passage[]) {
  for (const [i, start] of rows.entries()) {
    if (start.item.locationType !== "page" || !operatingRow.test(start.text)) continue;
    const page = start.item.locationValue;
    const end = rows.slice(i + 1, i + 13).findIndex(p => p.item.locationValue === page && adjustedRow.test(p.text));
    if (end < 1) continue; // An adjacent pair of headline totals has no adjustment rows.
    const bridge = rows.slice(i, i + end + 2);
    if (bridge.some(p => p.item.locationValue !== page || p.text.length > 450)) continue;
    const before = rows.slice(Math.max(0,i - 70),i);
    const headers = before.filter(p => p.item.locationValue === page &&
      (columnHeader.test(p.text) || unitRow.test(p.text) || /^20\d\d$/.test(p.text))).slice(-8);
    // A PDF may put only the reconciliation title and units on the preceding
    // page. Never borrow a different table's units based on proximity alone.
    if (!headers.some(p => unitRow.test(p.text))) {
      const prior = before.filter(p => Number(p.item.locationValue) === Number(page) - 1).slice(-5);
      if (prior.some(p => /reconciliation.*GAAP|经营利润调节表/i.test(p.text))) {
        headers.unshift(...prior.filter(p => unitRow.test(p.text) || /reconciliation|调节表/i.test(p.text)));
      }
    }
    return [...headers, ...bridge];
  }
  return [];
}

export function selectReviewPassages(pool: Passage[], mode: ReviewMode, question: string,
  ranked = search(pool, question, 16, mode !== "ask", mode)): Passage[] {
  const files = new Map<string, Passage[]>();
  for (const p of pool) {
    const id = p.item.sourceVersionId;
    const rows = files.get(id) ?? [];
    rows.push(p);
    files.set(id, rows);
  }
  const topics = [...reviewTopics[mode]];
  const includeEarnings = mode !== "ask" || earnings.test(question);
  if (includeEarnings) topics.push(unusual, marginDriver, netResult);
  if (mode !== "ask" || /\bARR\b|客户|订阅|adoption|customer/i.test(question)) {
    topics.push(/renewal.{0,65}(?:expir|includ)|(?:expire[sd]?|expir[ya]).{0,55}renew|续约.{0,20}计入/i,
      /(?:adoption|retention|churn) rates? (?:are|is) calculated|(?:采用|留存|流失)率.{0,20}计算/i);
  }
  const focus: Passage[] = [], tables: Passage[][] = [];
  for (const rows of Array.from(files.values()).slice(0,8)) {
    if (mode === "ask" && !ranked.some(p => p.item.sourceVersionId === rows[0]!.item.sourceVersionId)) {
      const alternate = search(rows, question, 1, true)[0];
      if (alternate) focus.push(alternate);
    }
    for (const topic of topics) {
      const hit = rows.find(p => topic.test(p.text) && !disclaimer.test(p.text));
      if (hit) focus.push(hit);
    }
    if (includeEarnings) tables.push(operatingBridge(rows));
    // Keep a short cash-flow reconciliation together, including the final
    // adjustments in later reports, before filling the budget with neighbors.
    if (mode !== "ask" || /cash|现金|回款/i.test(question)) {
      const title = rows.find(p=>p.item.locationType==="page" &&
        /reconciliation .{0,80}cash flow|现金流.{0,12}调节表/i.test(p.text));
      if (title) {
        const table = rows.filter(p=>p.item.locationType==="page" && p.item.locationValue===title.item.locationValue &&
          !isPrintNoise.test(p.text) && !isPageNumber.test(p.text) && !disclaimer.test(p.text));
        if (table.length<=24 && table.every(p=>p.text.length<=450)) tables.push(table);
      }
    }
  }
  const hits = [...new Set([...ranked.slice(0,mode === "ask" ? 10 : 13), ...focus])];
  const context = withContext(pool,hits);
  // Prioritize actual hits and complete tables over incidental neighbors.
  // Bound the serialized excerpts, including repeated file names and IDs.
  const kept = new Set<Passage>();
  let remaining = 27999;
  const keep = (rows: Passage[]) => {
    const extra = rows.filter(p => !kept.has(p));
    if (!extra.length || kept.size + extra.length > 144) return;
    const cost = extra.reduce((size,p) => size + JSON.stringify({ref:p.ref, file:p.item.materialTitle,
      location:p.item.locationValue, type:p.item.evidenceType, text:p.text}).length + 1, 0);
    if (cost > remaining) return;
    remaining -= cost;
    for (const p of extra) kept.add(p);
  };
  for (const p of hits) keep([p]);
  for (const table of tables) keep(table);
  for (const p of context) keep([p]);
  return pool.filter(p => kept.has(p));
}

/** Review blind spots from the underlying eligible documents. PDF labels often
 * wrap above a value or occur once on a page repeated across several tables.
 * Send them as separate references, never invent a merged table row. */
export function reviewSupplement(pool:Passage[],mode:ReviewMode,sent:Map<string,Passage>) {
  const extra=new Set<Passage>();
  const page=(p:Passage)=>p.item.sourceVersionId+"\0"+p.item.locationValue;
  const tablePages=new Set(Array.from(sent.values()).filter(p=>p.item.locationType==="page" &&
    /(?:\d[\d,]*\)?\s+){2,}\(?\d/.test(p.text)).map(page));
  let budget=3600;
  const add=(p:Passage|undefined)=>{
    if (!p || sent.has(p.ref) || extra.has(p) || p.text.length>300 || p.text.length>budget || extra.size>=32) return;
    if (isPrintNoise.test(p.text) || disclaimer.test(p.text)) return;
    budget-=p.text.length;
    extra.add(p);
  };
  if (mode==="crosscheck") {
    const covered=new Set<string>();
    for (const [i,p] of pool.entries()) {
      if (covered.has(p.item.sourceVersionId) || !/business model|subscription[s ]|hardware sales|revenue stream[s ]|收费模式|商业模式|订阅服务|硬件销售/i.test(p.text) ||
          guidance.test(p.text) || disclaimer.test(p.text)) continue;
      covered.add(p.item.sourceVersionId);
      for (const q of pool.slice(Math.max(i-1,0),i+2)) if (page(p)===page(q)) add(q);
    }
    // Reconcile financing outflows with buybacks and settlement flows.
    // Keep contract commitments separate from recognized revenue.
    for (const [i,p] of pool.entries()) {
      if (/commercial model|annual commitment|customers committed|合同承诺|商业化模式/i.test(p.text)) {
        add(p);
        if (pool[i+1] && page(pool[i+1]!)===page(p)) add(pool[i+1]);
      }
      if (/^(?:net )?cash flows? from financing activities|^筹资活动产生的现金流/i.test(p.text)) {
        for (const q of pool.slice(i,i+14)) {
          if (page(q)!==page(p)) break;
          add(q);
          if (/cash and cash equivalents at end|期末现金及现金等价物/i.test(q.text)) break;
        }
      }
    }
  } else if (mode==="challenge") {
    add(pool.find(p=>/subscription revenues? (?:of|was|grew|increased)|订阅收入.{0,16}(?:增长|达到|同比)/i.test(p.text)));
  }
  for (const p of pool) {
    if (p.item.locationType!=="page" || !tablePages.has(page(p))) continue;
    if (/(?:and related|and|related to the|related to|deferred|and associated|including|及相关|及其他)\s*$/i.test(p.text) ||
        /(?:repurchased|share repurchases|股份回购|回购普通股)/i.test(p.text) ||
        /(?:share|stock)[- ]based compensation|股份支付|股权激励费用/i.test(p.text)) add(p);
  }
  return [...extra];
}

export function conflictSources(pool: Passage[], conflicts: VcClaimConflict[], closed=false) {
  const allowed = new Map<string, Passage[]>();
  for (const p of pool) {
    const rows = allowed.get(p.item.id) ?? [];
    rows.push(p);
    allowed.set(p.item.id, rows);
  }
  return conflicts.filter(c => (c.status !== "open")===closed).flatMap(c => {
    const members = c.members.map(m => m.evidence.map(e => {
      const parts = allowed.get(e.id);
      if (!parts || parts.length === 1) return parts?.[0];
      for (const anchor of [e.quotedText, m.claimText]) {
        if (!anchor || anchor.length > 1400) continue;
        const exact = parts.find(p => normalize(p.text).includes(normalize(anchor)));
        if (exact) return exact;
      }
      // A claim may store the entire paragraph. Re-match the specific measure
      // and value rather than silently using that paragraph's final fragment.
      if (m.normalizedValueNumeric != null) {
        return parts.find(p => extractAllClaimFields(p.text).some(f =>
          f.metricKey === c.metricKey && f.normalizedValueNumeric === m.normalizedValueNumeric &&
          (!m.normalizedUnit || f.normalizedUnit === m.normalizedUnit) &&
          (!m.periodLabel || f.periodLabel === "unspecified" || f.periodLabel === m.periodLabel)));
      }
      return undefined;
    }).find(Boolean));
    if (members.length < 2 || members.some(m => !m)) return [];
    return [{ metric: c.metricKey, kind: c.conflictKind, refs: members.map(m => m!.ref) }];
  });
}

// Use only explicit same-currency terms, never defaults from the sample valuation model.
export function transaction(pool: Passage[]) {
  const seen = new Set<string>();
  const candidates = pool.flatMap(({ item }) => {
    if (seen.has(item.id) || item.evidenceType === "analyst_note") return [];
    seen.add(item.id);
    return draftCandidates(item, "project").filter(c => c.nature === "stated" && !c.historical &&
      ["preMoney", "roundSize", "investment", "postMoney"].includes(c.field));
  });
  const one = (key: string) => {
    const rows = candidates.filter(c => c.field === key);
    return new Set(rows.map(c => c.currency + ":" + c.amount)).size === 1 ? rows[0] : undefined;
  };
  const pre = one("preMoney"), round = one("roundSize"), check = one("investment"), post = one("postMoney");
  const blocked = { status: "missing_or_inconsistent_terms", refs: [] as string[] };
  const evidence=[...new Map(pool.map(p=>[p.item.id,p.item])).values()];
  if (mixedActiveRounds(evidence) || includesSecondary(evidence) || !pre?.currency || !round || pre.currency !== round.currency || pre.amount <= 0 || round.amount <= 0 ||
    (candidates.some(c => c.field === "postMoney") && (!post || post.currency !== pre.currency ||
      Math.abs(post.amount - pre.amount - round.amount) > .01))) return blocked;
  const validCheck = check && check.currency === pre.currency && check.amount > 0 && check.amount <= round.amount ? check : null;
  const refs = [pre, round, validCheck].flatMap(c => {
    if (!c) return [];
    const p = pool.find(p => p.item.id === c.evidenceId && draftCandidates({ ...p.item, quotedText: p.text }, "project")
      .some(f => f.nature === "stated" && !f.historical && f.field === c.field && f.amount === c.amount && f.currency === c.currency));
    return p ? [p.ref] : [];
  });
  if (refs.length !== (validCheck ? 3 : 2)) return blocked;
  // Pre-money and primary proceeds suffice for post-money. Only price a fund stake
  // when its own cheque is supported. A zero or invented cheque is not a valid input.
  const postMoney = pre.amount + round.amount;
  const entryPct = validCheck ? evaluateValuationModel({
    ...buildDefaultValuationInput({ stage: "", currency: pre.currency }),
    askingPreMoney: pre.amount / 1e6, roundRaiseAmount: round.amount / 1e6,
    investmentAmount: validCheck.amount / 1e6,
  }).reverseAsk.ownershipAtAskPct : null;
  return { status: "same_price_equity_scenario", currency: pre.currency, preMoney: pre.amount,
    round: round.amount, fundCheck: validCheck?.amount ?? null, postMoney, entryPct, refs: [...new Set(refs)] };
}
