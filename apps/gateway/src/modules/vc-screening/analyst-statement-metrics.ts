// Bind only the words immediately describing the amount. The same number may
// appear in an asset balance, a non-cash transaction and a cash-flow note.
const statementLabels: [string, RegExp][] = [
  ["nonCurrentAssets", /\bnon[- ]?current assets$|非流动资产(?:总额|合计)?$/i],
  ["currentAssets", /\bcurrent assets$|流动资产(?:总额|合计)?$/i],
  ["intangibleAssets", /\bintangible assets$|无形资产(?:总额|合计)?$/i],
  ["softwareDevelopment", /\bsoftware development(?: costs?)?$|软件开发(?:成本|支出)?$/i],
  ["otherAssets", /\bother assets$|其他资产(?:合计)?$/i],
  ["totalAssets", /\btotal assets$|\bassets in total$|总资产$|资产(?:总额|合计|总计)$/i],
  ["closingCash", /\b(?:closing|end[- ]of[- ]period) cash(?: balance)?$|\bcash at (?:the )?end of (?:the )?period$/i],
  ["openingCash", /\bopening cash(?: balance)?$/i],
  ["operatingExpenses", /\b(?:operating expenses?|opex)(?: since inception)?$|(?:营业|经营|运营)(?:费用|开支|支出)(?:总额|合计)?$/i],
  ["equityForIP", /\b(?:shares|stock) issued in exchange for intellectual property$|知识产权换股$/i],
  ["cashRepayment", /\b(?:loans?|debt) (?:settled|repaid) in cash$|现金(?:归还|偿还)(?:股东)?(?:借款|贷款|债务)$/i],
  ["forgivenDebt", /\b(?:loans?|debt) (?:forgiven|waived)(?: to paid[- ]in capital)?$|\b(?:forgiven|waived) (?:shareholder )?(?:loans?|debt)$|\b(?:loan|debt) forgiveness$|(?:债务|借款|贷款)(?:被|获)?(?:豁免|减免)$|(?:豁免|减免)(?:的)?(?:股东)?(?:债务|借款|贷款)?$/i],
  ["debtForShares", /\b(?:loans?|debt) (?:settled (?:in|with)|converted (?:to|into)) (?:common )?(?:stock|shares|equity)$|\bdebt[- ](?:to|for)[- ]equity (?:conversion|swap)$|债转股(?:金额)?$|(?:借款|债务|贷款)转股$|以(?:普通股|股份)偿还(?:股东)?(?:借款|债务|贷款)$/i],
];

const lowerBound = /\b(?:minimum|floor)(?: (?:offering|raise|funding|target|amount)){0,2}$|\b(?:offering|funding) (?:target|minimum)$|最低(?:募资|募集|融资|筹资)?(?:额|金额)?$|(?:募集|募资|融资)(?:下限|最低额)$/i;
const upperBound = /\b(?:maximum|cap|ceiling)(?: (?:offering|raise|funding|amount)){0,2}$|\b(?:offering|funding) (?:cap|maximum)$|最高(?:募资|募集|融资|筹资)?(?:额|金额)?$|(?:募集|募资|融资)(?:上限|最高额)$/i;
const raising = /\b(?:rais(?:e|es|ed|ing)|seek(?:s|ing)?|secured funding|funds received|funding (?:raised|round)|funds raised)\b|募资|募集(?:资金|到)?|融资(?:额|到账)?|筹(?:资|集|得)|到账/gi;
function fundingMetric(label: string, suffix: string) {
  label = label.trim().replace(/\s+(?:of|was|were|is|are)$|(?:为|是|达|约|[:：=])$/i, "").trimEnd();
  const funding = /\b(?:offering|rais(?:e|ed|ing)|funding|fundrais(?:e|ing))\b|募集|融资|募资|筹资/i.test(label);
  if (funding && lowerBound.test(label)) return "raiseMin";
  if (funding && upperBound.test(label)) return "raiseMax";
  const verb = [...label.matchAll(raising)].at(-1);
  if (!verb) return;
  const tail = label.slice(verb.index! + verb[0].length).trim();
  // The second endpoint must follow the first amount directly. Do not
  // propagate a plan across a later clause about money actually received.
  if (/^(?:(?:between|from)\s*)?(?:USD|GBP|EUR|CNY|[$£€¥])?\s*\d+(?:\.\d+)?\s*(?:million|[km]|万元?|亿元?|万?美元)?\s*(?:and|to|至|到|[-–—])$/i.test(tail)) return "raiseMax";
  if (/^(?:up to|at most|不超过|至多)$/i.test(tail)) return "raiseMax";
  if (/^(?:between|from|at least|至少)$/i.test(tail)) return "raiseMin";
  if (tail && !/^(?:a total|了|约|共计|总额|金额)$/i.test(tail)) return;
  if (/^\s*(?:to\b|至|到|[-–—])\s*(?:USD|GBP|EUR|CNY|[$£€¥])?\s*\d/i.test(suffix)) return "raiseMin";
  return "raiseAmount";
}

export function statementMetric(label: string, suffix: string, prefix = label): string | undefined {
  const metric = statementLabels.find(([, re]) => re.test(label))?.[0];
  if (metric) return metric;
  if (/^\s*(?:(?:shareholder )?(?:loans?|debt)\s+)?(?:(?:was|were)\s+)?(?:settled|repaid) in cash\b|^\s*(?:股东)?(?:借款|贷款|债务)?(?:以|用)现金(?:偿还|结清)/i.test(suffix)) return "cashRepayment";
  if (/^\s*(?:(?:in |of )?(?:shareholder )?(?:loans?|debt|reimbursable expenses?)\s+)?(?:(?:was|were|has been)\s+)?(?:forgiven|waived)\b|^\s*(?:的)?(?:股东)?(?:借款|贷款|债务)?(?:被|获)?(?:豁免|减免)/i.test(suffix)) return "forgivenDebt";
  if (/^\s*(?:(?:in |of )?(?:shareholder )?(?:loans?|debt)\s+)?(?:(?:was|were|has been)\s+)?(?:settled (?:in|with)|converted (?:to|into)) (?:common )?(?:stock|shares|equity)\b|^\s*(?:的)?(?:股东)?(?:借款|贷款|债务)?(?:转股|转为(?:普通股|股份|股权)|以(?:普通股|股份)结清)/i.test(suffix)) return "debtForShares";
  if (/^\s*(?:for|on|in) operating expenses?\b/i.test(suffix)) return "operatingExpenses";
  return fundingMetric(prefix, suffix);
}

// Ranges and caps describe an offering's terms, not a completed receipt.
// A reference to the actual amount raised in a subsequent clause is distinct.
export function inferredPlan(prefix: string, suffix: string): boolean {
  const metric = fundingMetric(prefix, suffix);
  return metric === "raiseMin" || metric === "raiseMax" ||
    metric === "raiseAmount" && /(?:\bseeking|\braising|\bto raise|\bseeks|(?:拟|计划|预计)(?:募集|募资|融资|筹资))\s*$/i.test(prefix);
}
