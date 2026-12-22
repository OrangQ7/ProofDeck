// Strip period tokens only when identifying measurements. Keep fiscal quarters
// separate from calendar quarters: their end dates need not coincide.
const fiscalPeriod = /(?<![a-z\d])(?:(FY\s*)?(20\d\d)\s*[-/]?\s*(Q[1-4]|H[12])|(Q[1-4]|H[12])\s*[-/]?\s*(FY\s*)?(20\d\d))(?![a-z\d])/i;
const chinesePeriod = /(20\d\d)\s*年\s*(?:第?\s*([一二三四1-4])\s*季度|([上下])半年)/;
const spelledQuarter = /\b(first|second|third|fourth)\s+quarter\s+(?:of\s+)?(fiscal(?:\s+year)?\s+|FY\s*)?(20\d\d)\b/i;
export function explicitSubperiod(text: string): string | undefined {
  const en = fiscalPeriod.exec(text);
  if (en) return (en[1] || en[5] ? "FY" : "") + (en[2] ?? en[6]) + "-" + (en[3] ?? en[4])!.toUpperCase();
  const zh = chinesePeriod.exec(text);
  if (zh) {
    const q = zh[2] ? Number(zh[2]) || "一二三四".indexOf(zh[2]) + 1 : 0;
    return zh[1] + (q ? "-Q" + q : zh[3] === "上" ? "-H1" : "-H2");
  }
  const spelled = spelledQuarter.exec(text);
  if (spelled) {
    const q = ["first","second","third","fourth"].indexOf(spelled[1]!.toLowerCase()) + 1;
    return (spelled[2] ? "FY" : "") + spelled[3] + "-Q" + q;
  }
}
const subperiodTokens = new RegExp([fiscalPeriod.source, chinesePeriod.source, spelledQuarter.source].join("|"), "gi");
export function withoutSubperiods(text: string): string {
  return text.replace(subperiodTokens, " ")
    .replace(/20\d\d\s*年\s*(?:前\s*[一二三]\s*季度|1\s*[—–\-~至到]\s*(?:1[0-2]|[2-9])\s*月)/g, " ")
    .replace(/\b[369]M\s*['’]?(?:20\d\d|\d\d)\b/gi, " ");
}
export function ambiguousSubperiod(text: string): boolean {
  return /\b(?:Q[1-4]|H[12]|quarter(?:ly)?|(?:three|six|nine)\s+months\s+ended)\b|季度|半年/i.test(text);
}

// Filter the claim's own clause. A separately printed employee total must
// survive a disclosure about grants, hires or a subset in the same sentence.
export const employeeSubset = /(?:志愿者|参与义诊|员工持股计划|股权激励|授予|获授|获赠|股票期权|限制性股|激励对象|获授人|受授人|受赠人|新(?:增|招|聘|入职)|离职|裁员|研发(?:团队|员工|人员)|员工(?:参与|参加|获得|获奖)|\b(?:volunteered|granted|grants?|grantees?|beneficiaries|award recipients?|awardees?|eligible participants?|awarded|awards?|rsus?|stock options?|share[- ]based|equity incentive|hired|new hires?|laid off|dismissed|departed|joined|participated|received|surveyed|responded)\b|\b(?:more than|over|at least|under)\s+[\d,]+\s+(?:employees?|staff|people)\b|[\d,]+\+\s*(?:employees?|staff|people)\b|\bpeople\s+(?:investing|attending|participating)\b|\b(?:HQ|office|branch)\s+(?:passing|reaching|with)\b)/i;
export function countScope(text: string): string {
  return text.replace(/(?:百分之|千分之)\s*\d+(?:\.\d+)?|(?<!\d)(?:\d[ \t]*){1,4}(?:\.\d+)?\s*(?:[%‰]|per\s*cent(?:age)?\b)/gi, "|");
}
export const separateMeasure = /\b(?:non[- ‑]?(?:gaap|ifrs)|adjusted|contract(?:ed)?\s+(?:[am]rr|revenues?|value|amount)|(?:tcv|acv|bookings))\b|经调整|非美国通用会计准则|(?:签约|合同)(?:收入|金额|额|价值|[am]rr)/i;
export const ambiguousMeasure = /(?:\b(?:arr|mrr|revenue)\b|营收|营业收入)\s*(?:\/|或|及|和|and\b|or\b)\s*(?:[am]rr\b|revenues?\b|contract\s+(?:amount|value)|合同(?:总?额|金额)|营业收入)/i;
