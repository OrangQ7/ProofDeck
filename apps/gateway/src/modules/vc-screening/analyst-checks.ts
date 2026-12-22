import { financialPhrasing, reportedLoss } from "./financial-phrasing.js";
import { businessIssue } from "./business-facts.js";
import { liquidityIssue } from "./analyst-liquidity.js";
import { projected, semanticIssue, tentative } from "./analyst-semantics.js";
import type { FinancialRow } from "./financial-tables.js";
import { statementMetric, inferredPlan } from "./analyst-statement-metrics.js";
import { scopedSalesMetric } from "./operating-measure-scope.js";
import { employeeSubset } from "./extraction-boundaries.js";

/**
 * Reject clear contradictions even when all digits were copied correctly.
 * This is a conservative consistency check, not verification of the investment thesis.
 */
function currency(s: string) {
  if (/港元|港币|HKD|HK\$/i.test(s)) return "HKD";
  if (/加元|加拿大元|CAD|C(?:A)?\$/i.test(s)) return "CAD";
  if (/澳元|AUD|A(?:U)?\$/i.test(s)) return "AUD";
  if (/日元|JPY/i.test(s)) return "JPY";
  if (/美元|美金|USD|US\$|\$/i.test(s)) return "USD";
  if (/英镑|GBP|£/i.test(s)) return "GBP";
  if (/欧元|EUR|€/i.test(s)) return "EUR";
  if (/人民币|RMB|CNY|元|¥/i.test(s)) return "CNY";
  return "";
}
const scales: Record<string,number> = {
  k:1e3, thousand:1e3, 千:1e3, 万:1e4, m:1e6, mm:1e6, mn:1e6, million:1e6, 百万:1e6, 亿:1e8,
  b:1e9, bn:1e9, billion:1e9, 十亿:1e9,
};
const normalize = (s: string) => s.normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g, "$1").replace(/[−‐‑]/g,"-")
  .replace(/百分之\s*(\d+(?:\.\d+)?)/g,"$1%").replace(/(\d)\s*per\s*cent\b/gi,"$1%");
const monthNames = "january february march april may june july august september october november december".split(" ");
const englishDate = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+((?:19|20)\d{2})\b/gi;

function endingDate(prefix:string,suffix:string) {
  const after = suffix.match(/^\s*(?:as of|(?:for |in )?(?:the )?(?:\w+ )?(?:months? |quarter |year )?ended)\s+[a-z]+\s+\d{1,2},?\s+\d{4}/i)?.[0] ?? "";
  const en = [...(prefix+" "+after).matchAll(englishDate)].at(-1);
  const other = [...prefix.matchAll(/((?:19|20)\d{2})(?:年|-)(\d{1,2})(?:月|-)(\d{1,2})日?/g)].at(-1);
  if (!en && !other) return;
  const [year,month,day] = en ? [en[3],monthNames.indexOf(en[1]!.toLowerCase())+1,en[2]] : other!.slice(1);
  return [year,String(month).padStart(2,"0"),String(day).padStart(2,"0")].join("-");
}

// Scope periods to the amount's own clause. A fiscal year can differ from
// the calendar year in the same announcement, so never compare the two.
function period(prefix: string, suffix: string) {
  const after = suffix.match(/^\s*(?:\((?:US\$|USD|RMB|CNY|GBP|EUR|[$¥£€])[^)]{1,30}\)\s*)?(?:in|for|during)\s+(?:the\s+)?(?:(?:Q[1-4]|(?:first|second|third|fourth) (?:fiscal )?quarter|(?:three|six|nine|twelve) months?|(?:full )?year)(?:\s+(?:of|ended|ending))?\s*)?(?:(?:FY|fiscal(?: year)?)\s*)?(?:\d{2,4}\b)?/i)?.[0] ?? "";
  // A prior comparator's date cannot be inherited by a new change calculation.
  const text = (prefix.split(/\band (?:an? )?(?:decrease|increase|change|decline|growth) (?:of|by)\b|%\s*change\b/i).at(-1) ?? "") + " " + after;
  const year = [...text.matchAll(/(?:\bFY|fiscal(?: year)?|财年)\s*['’]?(\d{2,4})(?!\d)|(\d{4})\s*财年/gi)].at(-1);
  const fiscal = year?.[1] ?? year?.[2];
  const calendar = !fiscal ? [...text.matchAll(/((?:19|20)\d{2})\s*年|(?:\bQ[1-4]|\bquarter(?: of)?|\b(?:in|for|during|year))\s+((?:19|20)\d{2})\b/gi)].at(-1) : undefined;
  const quarter = [...text.matchAll(/Q([1-4])(?!\d)|第?([一二三四1-4])(?:季度|财季)|\b(first|second|third|fourth) (?:fiscal )?quarter\b/gi)].at(-1);
  const q = quarter?.[1] ?? quarter?.[2] ?? quarter?.[3]?.toLowerCase();
  // A quarter of FY2027 is not the full year. ARR is a point-in-time metric,
  // so "annual recurring revenue" alone cannot assign an annual period.
  const months = quarter || /季度|财季|本季|当季|单季|三个月|3个月|\bquarter(?:ly)?\b|\bthree months?\b/i.test(text) ? 3
    : /九个月|9个月|\bnine months?\b/i.test(text) ? 9
    : /半年|六个月|6个月|\bsix months?\b|\bhalf[- ]year/i.test(text) ? 6
    : fiscal || /全年|年度(?!经常)|年(?:营收|营业收入|收入|利润)|\bannual(?! recurring)\b|\bfull[- ]year\b|\byear end(?:ed|ing)\b|\btwelve months?\b/i.test(text) ? 12
    : undefined;
  return {
    months,
    ending:endingDate(prefix,suffix),
    fiscalQuarter: /财季|fiscal quarter/i.test(text),
    fiscal: fiscal?.length === 2 ? "20" + fiscal : fiscal,
    calendar: calendar?.[1] ?? calendar?.[2],
    quarter: q && (["一","二","三","四"].indexOf(q)+1 || ["first","second","third","fourth"].indexOf(q)+1 || Number(q)),
  };
}

// Bind a figure to a directly adjacent metric. Avoid carrying a label across
// other values or prose: a table row or an unlabelled comparison can be ambiguous.
const directMetrics: Array<[string,RegExp]> = [
  ["vehicleSales", /(?:车辆销售(?:收入)?|汽车销售(?:收入)?|整车销售(?:收入)?|vehicle sales)$/i],
  ["costOfRevenue", /(?:营业成本|营收成本|销售成本|cost of (?:revenues?|sales))$/i],
  ["grossProfit", /(?:毛利(?:润)?|gross profit)$/i],
  ["contractArr", /(?:contracted ARR|已签约\s*ARR|合同\s*ARR)$/i],
  ["contractRevenue", /(?:\bcontract(?:ed)? (?:total |net |gross )?revenues?|(?:合同|签约)(?:的)?(?:总|营业总?)?(?:收入|营收))$/i],
  ["invoicedRevenue", /(?:\b(?:invoiced|billed) (?:total |net |gross )?revenues?|revenues? (?:billed|invoiced)|(?:开票|开具发票)(?:的)?(?:总|营业总?)?(?:收入|营收))$/i],
  ["collectedRevenue", /(?:\b(?:collected|cash) revenues?|revenues? collected|(?:已收款|实收|现金)(?:的)?(?:总|营业总?)?(?:收入|营收))$/i],
  ["deferredRevenue", /(?:\b(?:deferred|unearned|unrecogni[sz]ed|not (?:yet )?recogni[sz]ed) (?:net )?revenues?|revenues? (?:not (?:yet )?recogni[sz]ed|pending recognition)|(?:递延|预收|未确认|待确认|未实现|未入账)(?:的)?(?:营业)?收入)$/i],
  ["pipelineArr", /(?:\bpipeline\s+arr|arr\s+pipeline|(?:销售管线|意向|在谈)\s*ARR)$/i],
  ["pipelineMrr", /(?:\bpipeline\s+mrr|mrr\s+pipeline|(?:销售管线|意向|在谈)\s*MRR)$/i],
  ["newArr", /(?:净新增?|新增|net new)\s*(?:ARR|annual recurring revenue|年度?经常性收入)$/i],
  ["arr", /(?:\bARR|annual recurring revenue|年(?:化|度)?经常性收入)$/i],
  ["mrr", /(?:\bMRR|monthly recurring revenue|月(?:度)?经常性收入)$/i],
  ["contract", /(?:合同(?:总?金?额|价值|总价)|签约(?:金额|额)|(?:total )?contract (?:value|amount)|bookings|\bTCV)$/i],
  ["fcf", /(?:自由现金流(?:量)?|free cash flow|\bFCF)$/i],
  ["ocf", /(?:net cash \(used in\)\/provided by operating activities|经营(?:活动)?(?:产生的)?(?:净?现金流(?:量)?(?:净额)?|现金净流[入出]|净流[入出])|operating cash flow|cash flow from operations|net cash (?:provided by|used in|used by) operating activities|\bOCF)$/i],
  ["financing", /(?:(?:筹资|融资)(?:活动)?(?:净?现金流(?:量)?(?:净额)?|现金净流[入出]|净流[入出])|financing cash flow|net cash (?:provided by|used in|used by) financing activities)$/i],
  ["closingCash", /(?:期末现金(?:及现金等价物)?(?:余额)?|ending cash(?: balance)?|cash(?: and cash equivalents)?,? (?:at )?end of (?:the )?period)$/i],
  ["openingCash", /(?:期初现金(?:及现金等价物)?(?:余额)?|beginning cash(?: balance)?|cash(?: and cash equivalents)?,? (?:at )?beginning of (?:the )?period)$/i],
  ["taxRefund", /(?:(?:所得税)?退税(?:额|款)?|(?:所得)?税退款|(?:income )?tax refunds?(?: related to [a-z]+)?)$/i],
  ["buyback", /(?:回购(?:股份|股票|普通股)?(?:金额|支出)?|(?:(?:stock|share) )?(?:repurchases?|buybacks?)(?: of (?:common stock|shares))?)$/i],
  ["restructuring", /(?:重组(?:成本|费用|开支)|restructuring (?:charges?|costs?|expenses?))$/i],
  ["stockCompensation", /(?:股权(?:激励|薪酬)(?:成本|费用)?|(?:stock|share)[ -]based compensation(?: expense)?)$/i],
  ["research", /(?:研发(?:成本|费用|支出)|research and development(?: (?:expense|cost)s?)?|\bR&D)$/i],
  ["retention", /(?:客户留存率|客户续约率|留存率|续约率|(?:customer )?retention(?: rate)?|renewal rate)$/i],
  ["churn", /(?:流失率|churn(?: rate)?)$/i],
  ["concentration", /(?:客户集中度|(?:客户|客户收入)(?:贡献|占比)|customer concentration|(?:top|largest) [^.]{1,30}?(?:account(?:s|ed)? for|represent(?:s|ed)?))$/i],
  ["vehicleMargin", /(?:整车毛利率|车辆毛利率|vehicle margin)$/i],
  ["grossMargin", /(?:毛利率|gross margin)$/i],
  ["operatingMargin", /(?:(?:营业|经营)利润率|operating margin)$/i],
  ["operating", /(?:(?:营业|经营)(?:利润|亏损)|operating (?:income|profit|loss)|(?:income|loss) from operations)$/i],
  ["net", /(?:净利润|净利|净亏损|net (?:profit|income|loss))$/i],
  ["revenue", /(?:营收|收入|revenues?|sales)$/i],
];
// Strip trailing qualifiers only. Do not carry a label across another value
// or noun phrase. Consuming one suffix per pass avoids nested repetitions.
const qualifiers = [
  /\b(?:of|was|were|is|are|at|totaled|reached|negative|positive|stood at|amounted to|a total of)$/i,
  /\b(?:qoq|quarter[- ]over[- ]quarter|guidance|forecast|target|projected|expected|to be|grew|rose|increased|fell|decreased|dropped|declined|growth|up|down|by|to|year[- ]over[- ]year|yoy)$/i,
  /(?:为|是|达(?:到)?|共计|合计|约|录得|正|负|同比|环比|增长率?|减少|增加|下降|下滑|下跌|上升|升至|降至|上升至|下滑至|降|升|增|指引|目标|预计|预测|预期|将|[:：=+(-])$/,
];
function binding(prefix: string, suffix: string, pct: boolean, quantity="") {
  let label = prefix.trim();
  for (;;) {
    const qualifier = qualifiers.find(pattern=>pattern.test(label));
    if (!qualifier) break;
    label = label.replace(qualifier,"").trimEnd();
  }
  // A grant counts recipients, not total headcount.
  if (!pct) {
    const grantees = /(?:\bgrantees?|awards? granted|(?:granted|awarded|issued)(?: [a-z -]{1,24})? to|授予(?:给)?|获授|股权激励|激励对象|受激励|获奖)[^\d]{0,18}$/i.test(prefix)
      || /^\s*(?:名|位)?(?:员工|雇员|employees?\b)?\s*(?:授予|获得|获授|获赠|受授|获股|(?:who )?(?:received|were (?:granted|awarded))\b)/i.test(suffix)
      || /^\s*(?:名|位)?(?:获授|获奖|激励对象|grantees?\b)/i.test(suffix);
    const employees = /^\s*(?:名|位|个)?(?:研发|全职|在职|正式|new |full[- ]time )?(?:员工|雇员|employees?\b)/i.test(suffix)
      || /(?:员工|雇员)(?:总数|人数|数|总人数|数量|总计)?$|(?:总人数|职工人数|headcount|employees?|staff|grantees?|激励对象)$/i.test(label)
      || /^\s*(?:人|名|位)?(?:是|为|代表)(?:该公司|公司|集团)?(?:员工总数|总人数)/.test(suffix);
    if (employees || (grantees && /^\s*(?:人|位|名|grantees?\b)/i.test(suffix))) {
      const near = prefix.split(/\d/).at(-1)! + " " + quantity + " " + suffix.split(/[\d;；,，。]|\.\s+/)[0];
      return {metric:grantees ? "grantees" : employeeSubset.test(near) ? "employeeSubset" : "employees"};
    }
    if (/^\s*(?:名|位|个|家|大)?(?:付费|订阅|试用|试点|企业|活跃|pilot |trial |paid |paying |subscription |enterprise |largest |new )?(?:客户|customers?\b)/i.test(suffix) ||
        /(?:客户(?:数|数量|总数|家数)?|customers?|customer count)$/i.test(label)) {
      const subset = /(?:前|最大|top|largest|lost|new|新增|流失)\s*$/i.test(prefix) || /^\s*(?:largest customers?|new customers?|大客户)/i.test(suffix);
      return {metric:subset ? "customerSubset" : "customers"};
    }
  }
  // Use the closest accounting basis. A comparison can contain both in one clause.
  const trailing = suffix.match(/^\s*[(（]\s*(非\s*GAAP|non[- ]?GAAP|unadjusted|adjusted|调整后|GAAP|未调整)\s*[)）]/i)?.[1];
  const qualifier = trailing ?? [...label.matchAll(/非\s*GAAP|non[- ]?GAAP|unadjusted|adjusted|调整后|GAAP|未调整/gi)].at(-1)?.[0];
  const basis = !qualifier ? undefined : /^(?:非|non|adjusted|调整后)/i.test(qualifier) ? "adjusted" : "reported";
  const following = pct && suffix.match(/^\s*(?:(?:increase|decline|decrease|growth|drop) in |of (?:our |total )?)?((?:gross|operating|vehicle) margin|customer retention(?: rate)?|revenues?|net (?:income|profit)|churn rate)\b/i)?.[1];
  const impact = !pct && /^\s*(?:impact on (?:the )?(?:timing of )?revenue|(?:对)?收入确认(?:时点)?的影响)/i.test(suffix);
  const metric = statementMetric(label, suffix, prefix) ?? (impact ? "revenueImpact" : undefined) ?? directMetrics.find(([,re])=>re.test(label))?.[0]
    ?? (following ? directMetrics.find(([,re])=>re.test(following))?.[0] : undefined);
  return {metric:scopedSalesMetric(metric,prefix,suffix),basis};
}

// Distinguish a change *by* a percentage from a change *to* a level.
function changeDirection(prefix: string, unit: string, suffix: string): number {
  if (unit !== "%" && !/^(?:pts?|percentage points?|个?百分点)$/i.test(unit)) return 0;
  if (/^\s*(?:increase|growth) in\b/i.test(suffix)) return 1;
  if (/^\s*(?:decline|decrease|drop) in\b/i.test(suffix)) return -1;
  if (/(?:下降|减少|下滑|下跌|收窄|缩减|降低|下调|减小|下行|减|降|(?:\bdown|\bfell|\bdecreas(?:e|ed)|\bdeclin(?:e|ed)|\bdropped)(?: by| of)?)\s*$/i.test(prefix)) return -1;
  if (/(?:增长|增加|上升|提升|上涨|扩大|提高|上调|增|升|(?:\bup|\brose|\bgrew|\bincreas(?:e|ed)|\bgrowth)(?: by| of)?)\s*$/i.test(prefix)) return 1;
  return 0;
}

const currencyToken = /US\$|HK\$|C(?:A)?\$|A(?:U)?\$|USD|RMB|CNY|GBP|EUR|JPY|HKD|CAD|AUD|人民币|美元|美金|英镑|欧元|港币|港元|加元|澳元|日元|[$¥£€]/i.source;
const magnitudeToken = /%|pts?\b|percentage points?\b|个?百分点|thousand\b|million\b|billion\b|mn\b|mm\b|bn\b|[kmb]\b|百万|十亿|千|万|亿/i.source;
const amount = new RegExp('(' + currencyToken + ')?\\s*(\\(?-?)\\s*(\\d+(?:\\.\\d+)?)\\)?\\s*(' + magnitudeToken +
  ')?\\s*(?:(' + currencyToken + '|元)(?!\\s*\\(?-?\\d))?', 'gi');
function facts(raw: string) {
  // Filings flatten superscript references into words such as "Vehicle
  // margin2 was" or "Non-GAAP3 net income". Only strip a glued footnote
  // with the accompanying grammar. "Revenue 2 million" remains an amount.
  const s = financialPhrasing(normalize(raw))
    .replace(/\b(margin|cash flow|profit|loss|revenues?|expenses?)\d{1,2}(?=\s+(?:was|were|is|are|of|reached|stood at)\b)/gi,"$1")
    .replace(/\b(non[- ]GAAP)\d{1,2}(?=\s+(?:income|net|operating|loss|gross)\b)/gi,"$1");
  const matches = s.matchAll(amount);
  let last: { end: number; currency: string; direction: number; binding: ReturnType<typeof binding>;
    period: ReturnType<typeof period>; pct: boolean } | undefined;
  return [...matches].map(m => {
    const clauses = (s.slice(Math.max(0,m.index!-110),m.index!).split(/[。；;！\n]|\.\s+/).at(-1) ?? "").split(/[，,]/);
    const prefix = clauses.at(-1) ?? "";
    const previous = clauses.at(-2) ?? "";
    const before = /^\s*(?:19|20)\d\d\s*$/.test(previous) && /\b[a-z]+\s+\d{1,2}$/i.test(clauses.at(-3) ?? "")
      ? clauses.at(-3) + ", " + previous.trim() : previous;
    const periodPrefix = /(?:\b(?:Q[1-4]|FY\s*\d{2,4})|季度|财季|年|全年|半年|\b(?:19|20)\d\d|\b[a-z]+\s+\d{1,2})\s*$/i.test(before)
      ? before + ", " + prefix : prefix;
    const end = m.index! + m[0].length;
    const suffix = s.slice(end,end+88);
    const unit = m[4]?.toLowerCase() ?? "";
    const points = /^(?:pts?|percentage points?|个?百分点)$/i.test(unit);
    const comparison = unit==="%" || points
      ? prefix.split(/[\d%]/).at(-1)! + " " + (suffix.match(/^\s*(?:同比|环比|yoy|qoq|(?:year|quarter)[- ]over[- ](?:year|quarter))/i)?.[0] ?? "") : "";
    const versus = /环比|qoq|quarter[- ]over[- ]quarter/i.test(comparison) ? "qoq"
      : /同比|yoy|year[- ]over[- ]year/i.test(comparison) ? "yoy" : undefined;
    const code = currency((m[1] ?? "") + (m[5] ?? ""));
    // Uppercase MM denotes millions only with an unambiguous currency.
    // Keep dimensional measurements such as 20 mm out of monetary matches.
    const unclearMM = unit==="mm" && (m[4]!=="MM" || !code ||
      (!!m[1] && !!m[5] && currency(m[1])!==currency(m[5])));
    const loss = reportedLoss(prefix) || (!!code && /\b(?:company|issuer|group|we|it)\s+lost\s*$/i.test(prefix)) ||
      /(?:net loss|operating loss|loss from operations|loss of|net cash used|negative|亏损|净流出|为负)[^\d]{0,36}$/i.test(prefix);
    const profit = /(?:net profit|net income|operating income|income from operations|positive|利润为|盈利|净利润|净流入|为正)[^\d]{0,10}$/i.test(prefix);
    const signed = (m[2]?.includes("-") || /-\s*$/.test(prefix)) &&
      !/\d\s*-\s*$/.test(prefix + (m[2] ?? ""));
    const parens = (m[2]?.includes("(") || /\(\s*$/.test(prefix)) && (m[0].includes(")") || /^\s*\)/.test(suffix));
    // RMB80 million (US$11 million) is a translated amount, not a loss.
    // Keep accounting parentheses for standalone amounts, including $(3.1).
    const conversion: typeof last = last && code && last.currency && last.currency !== code &&
      /^\s*\(?\s*$/.test(s.slice(last.end,m.index!)) && parens ? last : undefined;
    let {metric,basis}: ReturnType<typeof binding> = conversion?.binding ?? binding(prefix,suffix,unit==="%",m[3]);
    const scopePeriod: ReturnType<typeof period> = conversion?.period ?? period(periodPrefix,suffix);
    // In a list of like-for-like margins, attach each date to its own
    // percentage. A different label or a growth clause starts a new metric.
    if (!metric && last?.pct && unit==="%" && last.binding.metric?.endsWith("Margin")) {
      const bridge = s.slice(last.end, m.index!).trim();
      if (/^(?:(?:in|for) (?:the )?(?:first|second|third|fourth|Q[1-4])(?: quarter)?(?: of)?(?: \d{4})?)?[,，]?\s*(?:compared (?:with|to)|versus|vs\.?|and|对比|相比之下|而|及)\s*(?:negative|positive|负)?$/i.test(bridge))
        ({metric,basis}=last.binding);
    }
    const adjustment = /(?:\bless\s*:|扣除|减去|减项|减[：:]|回购支出|净流出|\bdeduct(?:ed|ing)?\b|\bsubtract(?:ed|ing)?\b)[^\d]{0,40}$/i.test(prefix) ? -1
      : /(?:\badd(?:ed|ing)?(?: back)?\b|加回|加上|加项|加[：:]|净流入)[^\d]{0,40}$/i.test(prefix) ? 1 : 0;
    const direction: number = signed ? -1 : conversion ? conversion.direction : parens || loss ? -1
      : adjustment || (profit || metric || code ? 1 : 0);
    if (unit==="%" && !metric && last?.binding.metric==="revenue" &&
        /^[,，]?\s*(?:representing )?(?:an? )?(?:up|down|increase of|decrease of|growth of|同比增长|同比下降)\s*$/i.test(s.slice(last.end,m.index!)))
      metric="revenue";
    // Date tokens between two comparative percentages are not new metrics.
    if (code || unit || metric || !last?.pct)
      last = {end, currency:code, direction, binding:{metric,basis}, period:scopePeriod, pct:unit==="%"};
    // The issuing quarter can differ from the period being forecast. A year
    // label is not a measure belonging to the preceding quarter.
    const fiscalLabel = !unit && !code && /^\d{2,4}$/.test(m[3]!) &&
      (/(?:\bFY|fiscal(?: year)?|财年)\s*['’]?\s*$/i.test(prefix) || /^\s*财年/.test(suffix));
    const dateLabel = fiscalLabel || (!unit && !code && (/(?:\bQ|第)\s*$/i.test(prefix) && /^[1-4]$/.test(m[3]!)
      || /^(?:年|月|日|季度|财季)/.test(suffix) || /(?:\bQ[1-4]|\bquarter(?: of)?|\byear|\bin|\bfor|\b[a-z]+ \d{1,2},)\s*$/i.test(periodPrefix) && /^(?:19|20)\d\d$/.test(m[3]!)));
    // Distinguish "revenue was $X" from "guidance was $X". An adjacent
    // forecast or estimate in a new clause cannot qualify a factual claim.
    const qualifier = suffix.match(/^\s*(?:\(\s*)?(?:forecast|guidance|estimated|target|budgeted|projected|预期|预测|指引|目标|预算)/i)?.[0] ?? "";
    const scope = prefix+" "+qualifier;
    const change = changeDirection(prefix,unit,suffix);
    const explicitSign = (points || unit==="%") && !change &&
      (signed || parens || loss || /\+\s*$/.test(prefix)) ? direction : 0;
    return { value:m[3], dateLabel, unclearMM, points, versus, scale:scales[unit] ?? (code ? 1 : undefined), pct:unit==="%", currency:code, direction, metric, basis,
      change, explicitSign, ...scopePeriod,
      plan:projected(scope) || inferredPlan(prefix,suffix),
      actual:!uncertain.test(prefix) && !tentative(prefix+suffix.split(/[,;。]|\.\s+/)[0]) &&
        (!!metric || /已实现|实际(?:收入|营收|销售|利润|业绩)|(?:actual|reported) (?:revenue|profit|income|sales)/i.test(prefix)) };
  });
}

// More specific labels must precede their components (e.g. net new ARR and ARR).
const labels: Record<string, RegExp> = {
  newArr: /净新增\s*ARR|net new ARR/gi,
  arr: /ARR\b/gi,
  fcf: /自由现金流|free cash flow|\bFCF\b/gi,
  ocf: /经营(?:活动)?现金流|operating cash flow|cash flow from operations|\bOCF\b/gi,
  cashFlow: /现金流|cash flow/gi,
  adjustedOperating: /(?:非\s*GAAP|non[- ]GAAP|adjusted|调整后)\s*(?:经营收入|经营利润|营业利润|operating income|income from operations|operating profit)/gi,
  operating: /经营利润|营业利润|operating income|income from operations|operating profit/gi,
  net: /净利润|净利|净亏损|net (?:profit|income|loss)/gi,
  revenue: /营收|收入|revenue/gi,
};
function metrics(text: string) {
  const result: string[] = [];
  for (const [name,re] of Object.entries(labels)) {
    const rest = text.replace(re, " ");
    if (rest !== text) result.push(name);
    text = rest;
  }
  return result;
}
const uncertain = /是否|无法|不能|不应|未必|并非|不是|不代表|尚未|不足以|可能|如果|假设|(?:^|\s)若|看似|\b(?:not|no|cannot|could|would|if|whether|may|might|unconfirmed)\b/i;
function conflictingDirection(text: string) {
  return text.split(/[。；;！？!?\n]|\.\s+/).some(sentence => {
    const seen = new Map<string, number>();
    let subject = "";
    for (const clause of sentence.split(/[，,:：]/)) {
      if (uncertain.test(clause)) continue;
      const same = /同向|同方向|方向(?:相同|一致)|same (?:direction|sign)/i.test(clause);
      const opposite = /反向|方向(?:相反|不一致|不同)|一正一负|opposite (?:directions?|signs?)/i.test(clause);
      if (!same && !opposite) continue;
      const pair = metrics(clause);
      if (pair.length >= 2) subject = pair.join("/");
      else if (pair.length || !/^(?:因此|所以|故|但|而|两者|二者|方向|同向|\s*(?:so|thus|they|both|but|therefore)\b)/i.test(clause)) continue;
      if (!subject) continue;
      // A loss and positive cash flow can both improve over the same period.
      const trend = /趋势|变化|走势|增速|同比|环比|变动|trend|change|year.over.year|quarter.over.quarter/i.test(clause);
      const key = subject + "/" + trend;
      const sign = same ? 1 : -1;
      if (seen.get(key) === -sign) return true;
      seen.set(key, sign);
    }
    return false;
  });
}

const record = /创(?:下|造)?(?:了)?(?:历史)?新?纪录|创(?:下)?历史新高|破纪录|历史最高|\ball.time (?:record|high)|\brecord[ -](?:high|breaking|level)|\b(?:set|sets|reached|hit|posted|reported|achieved) (?:a |an? new )?record\b|\brecord (?:free cash flow|FCF|net new ARR|revenue|profit|operating income)/i;
function recordClaims(s: string) {
  return normalize(s).split(/[。；;，,！？!?\n]|\.\s+/).map(c => c.trim()).filter(c =>
    record.test(c) && !uncertain.test(c) && !/未创|没有创|能否|尚无|未证实|难以证明|未经证实|并未|\b(?:we|to|companies|they) record\b/i.test(c));
}
function unsupportedRecord(text: string, passages: string[]) {
  const claims = recordClaims(text);
  if (!claims.length) return false;
  const support = passages.flatMap(recordClaims);
  const supported = new Set(support.flatMap(metrics));
  return !support.length || claims.some(c => metrics(c).some(name => !supported.has(name)));
}

type Bindings = (FinancialRow | undefined)[];
export function consistencyIssue(analysis: string, passages: string[], contexts: string[] = passages, bindings:Bindings=[], originals:string[]=[]): string | null {
  if (conflictingDirection(analysis)) return "conflicting_direction";
  if (unsupportedRecord(analysis, passages)) return "unsupported_record";
  return numericIssue(analysis, contexts, bindings, originals) ?? semanticIssue(analysis,contexts)
    ?? liquidityIssue(analysis,contexts,originals);
}

type Fact = ReturnType<typeof facts>[number] & { table?: boolean; partialPeriod?:boolean; declaredQuarter?:number };
/** Only constrain numbers actually present in a citation. A table header adds
 * metadata to that number, never additional values, uncited totals or dates.
 * Preserve separate alternatives when the same magnitude occurs twice. */
function citedFacts(text:string, row?:FinancialRow, original?:string): Fact[] {
  const quoted = facts(text);
  if (!row) {
    if (!original || original===text || !original.includes(text.trim())) return quoted;
    // A selected USD translation may start inside parentheses. A comparison
    // may omit the margin label. Recover their roles from the original line,
    // but never add a number that was not in the selected passage.
    const context = facts(original);
    return quoted.map(b=>{
      if (b.dateLabel) return b;
      const candidates=context.filter(c=>!c.dateLabel && c.value===b.value && c.pct===b.pct && c.points===b.points);
      return candidates.length===1 ? candidates[0]! : b;
    });
  }
  const label = row.label.replace(/\s*\((?:non[- ]?)?GAAP\)$/i,"");
  const metric = binding(label,"",false).metric;
  return quoted.flatMap(b=>{
    if (b.dateLabel) return [b];
    const basis = row.basis==="non-GAAP" ? "adjusted" : row.basis==="GAAP" ? "reported" : b.basis;
    const matches: Fact[] = [];
    if (b.points || (b.pct && !row.marginValues)) {
      const changes = b.points ? [row.changePoints,row.quarterChangePoints] : [row.changePercent,row.quarterChangePercent];
      for (const [index,value] of changes.entries()) {
        if (value==null || Math.abs(value)!==Number(b.value)) continue;
        matches.push({...b,table:true,metric:metric??b.metric,basis,direction:0,change:Math.sign(value),
          versus:index===0?"yoy":"qoq"});
      }
      return matches.length ? matches : [b];
    }
    if (!!row.marginValues !== b.pct) return [b];
    for (const [index,value] of row.values.entries()) {
      if (value===null || Math.abs(value)!==Number(b.value)) continue;
      const cell = row.columns[index];
      if (!cell) continue;
      const [start,end] = cell.period.split("/");
      const [year,month,day] = (end ?? start!).split("-").map(Number);
      const [beginYear,beginMonth,beginDay] = start!.split("-").map(Number);
      const duration = end && beginDay===1 && day!>=28
        ? (year!-beginYear!)*12 + month!-beginMonth! + 1 : undefined;
      // Only natural three-month quarters can be identified by number here.
      // A fiscal Q3, for example, can end in October.
      const quarter = duration===3 && month!%3===0 ? month!/3 : undefined;
      matches.push({...b,table:true,metric:metric??b.metric,basis,
        currency:row.marginValues?"":cell.currency,scale:row.marginValues?undefined:cell.scale,
        declaredQuarter:cell.fiscalQuarter, fiscal:cell.fiscalYear,
        direction:Math.sign(value),months:duration,partialPeriod:!!end && !duration,quarter,calendar:String(year),ending:end??start});
    }
    return matches.length ? matches : [b];
  });
}

export function numericIssue(analysis: string, contexts: string[], bindings:Bindings=[], originals:string[]=[]): string | null {
  const evidence = contexts.flatMap((text,i)=>citedFacts(text,bindings[i],originals[i]));
  for (const a of facts(analysis)) {
    const matches = evidence.filter(b => a.value === b.value && a.pct === b.pct);
    if (a.dateLabel) continue; // Numeric presence is independently checked in validateRows.
    const candidates = matches.filter(b=>!b.dateLabel);
    const count = a.metric==="employees" || a.metric==="grantees" || a.metric==="customers" || a.metric==="employeeSubset" || a.metric==="customerSubset";
    // A repeated numeral in a date, contract term or shipment volume does not
    // authorize a headcount, even when another quote mentions the right subject.
    if (count && !candidates.some(b=>b.metric===a.metric)) return "metric_mismatch";
    if (matches.length && !candidates.length && (a.scale || a.currency)) return "amount_mismatch";
    if (!candidates.length) continue; // Computed or novel values are handled in validate().
    const sameTime = candidates.filter(b => !(a.fiscal && b.fiscal && a.fiscal !== b.fiscal) &&
      !(a.months && b.partialPeriod) &&
      !(a.ending && b.ending && a.ending !== b.ending) &&
      !(a.calendar && b.calendar && a.calendar !== b.calendar) &&
      !(a.months && b.months && a.months !== b.months) &&
      !(a.quarter && b.declaredQuarter && a.quarter !== b.declaredQuarter && (a.fiscalQuarter || a.fiscal || !b.quarter)) &&
      !(a.quarter && b.quarter && a.quarter !== b.quarter && !(b.table && (a.fiscalQuarter || a.fiscal))) &&
      !(a.versus && b.versus && a.versus !== b.versus));
    if (!sameTime.length) return "period_mismatch";
    // Do not silently strip "adjusted" from an earnings or margin figure.
    // FCF and ARR already have issuer-specific definitions and need separate review.
    const requireQualifier = !a.basis && a.metric && ["operating","net","operatingMargin","grossMargin","research","revenue","operatingExpenses"].includes(a.metric);
    const sameMetric = sameTime.filter(b => (count ? b.metric===a.metric : !(a.metric && b.metric && a.metric!==b.metric)) &&
      !(a.basis && b.basis && a.basis!==b.basis) &&
      !(requireQualifier && a.metric===b.metric && b.basis==="adjusted"));
    if (!sameMetric.length) return "metric_mismatch";
    // A margin or retention rate is itself a percentage. Its growth rate
    // cannot be substituted for that level, even if the digits are identical.
    const rate = a.pct && a.metric && ["grossMargin","vehicleMargin","operatingMargin","retention","churn","concentration"].includes(a.metric);
    const amounts = sameMetric.filter(b =>
      a.points===b.points &&
      !((a.unclearMM || b.unclearMM) && (a.currency || b.currency || a.metric==="revenue" || a.metric==="arr" || a.metric==="mrr")) &&
      !(rate && b.metric===a.metric && a.change!==b.change) &&
      !(b.table && b.versus && a.explicitSign && a.explicitSign!==b.change) &&
      !(b.table && b.versus && !a.change && !a.explicitSign && !a.versus && !a.points && !a.plan && a.metric) &&
      !(b.table && b.scale && b.scale>1 && !a.scale && a.metric && !a.pct) &&
      !(a.scale && b.scale && a.scale !== b.scale) &&
      !(a.currency && b.currency && a.currency !== b.currency) &&
      !(a.change && b.change && a.change !== b.change) &&
      !(a.direction && b.direction && a.direction !== b.direction));
    if (!amounts.length) return "amount_mismatch";
    if (a.actual && !a.plan && amounts.every(b => b.plan)) return "forecast_as_actual";
  }
  return businessIssue(analysis, contexts);
}

export function hasContradiction(analysis: string, passages: string[]) {
  return consistencyIssue(analysis, passages) !== null;
}
