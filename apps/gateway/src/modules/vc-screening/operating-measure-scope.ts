// A sales opportunity or a customer cohort is not a company total.
// Keep the original quotation for review, including the excluded cohorts.
const opportunity = /\b(?:pipeline|prospective|potential|un(?:signed|committed|contracted)|non[- ]binding|letters? of intent|lois?|mous?)\b|意向|潜在|在谈|商机|销售管线|销售漏斗|未签(?:约|署)|待签(?:约|署)|拟签约|未落地|未转化/i;
const contingentSale = /\b(?:assuming|if|subject to|contingent on)\b[^;。]{0,65}\b(?:pilots?|trials?|convert(?:s|ed)?|conversions?|closing)\b|(?:若|假设|假如|如果)[^;。]{0,20}(?:试点|试用|转化|转正|转付费|签约)/i;
const runRateChange = /\b(?:new|incremental|signed|contracted|expansion|contraction|churn(?:ed)?|lost|added)\s+(?:[am]rr|(?:annual|monthly)\s+recurring revenue)\b|\b[am]rr\s+(?:churn|lost|added|expansion|contraction)\b|(?:新增|新签|签约|合同|流失|增购|扩张|缩减|减少)(?:的)?\s*(?:[am]rr|[年月]度?经常性收入)|[am]rr\s*(?:净?新增|流失|增购|减少)/i;
// A comparison can express a delta in currency without stating the closing level.
const revenueDelta = /(?:营收|收入)\s*(?:同比|环比|较上月|较去年同期)?\s*(?:增长|增加|上升|减少|下降|下滑|降低)(?:了)?\s*(?:(?:人民币|美元|英镑|[$£¥￥])\s*)?[\d,.]+\s*(?:亿|千|万|元|美元|英镑)|\brevenues?\s+(?:rose|grew|fell|increased|decreased|declined)\s+by\s+(?:GBP|RMB|USD|EUR|CNY|[$£€¥￥])/i;
const resultingLevel = /\bto\s+(?:GBP|RMB|USD|EUR|CNY|[$£€¥￥])|(?:达到|增至|降至|至|到)\s*(?:人民币|美元|英镑|[$£¥￥])?\s*\d/i;
const unearned = /\b(?:deferred|unearned|unrecogni[sz]ed|not (?:yet )?recogni[sz]ed)\s+(?:net\s+)?revenues?\b|\brevenues?\s+(?:not (?:yet )?recogni[sz]ed|pending recognition)\b|(?:递延|预收|未确认|待确认|未实现|未入账)(?:的)?\s*(?:营业)?收入/i;
// Invoice and collection dates need not match the date on which revenue
// is recognised. Keep these clauses available as original evidence only.
const billings = /\b(?:invoiced|billed|cash|collected|contract(?:ed)?)\s+(?:(?:total|net|gross)\s+)?revenues?\b|\brevenues?\s+(?:billed|invoiced|collected)\b|(?:开票|开具发票|已收款|实收|现金|签约|合同)(?:的)?\s*(?:总|营业总?)?(?:收入|营收)/i;
const invoicedAmount = /[（(]\s*(?:已?开票|签约|合同(?:总?额|金额)|invoiced|billed|contract(?:ed)?(?: value)?)\s*[）)]/i;
const inactiveRunRate = /\bcontractually committed\s+[am]rr\b|\bnot (?:yet )?(?:live|effective|activated)\b|(?:尚未|未|待)生效(?:的)?(?:合同|\s*[am]rr)|[am]rr[^;。]{0,40}(?:尚未|未|待)生效/i;
const unitRevenue = /\b(?:revenues?\s*(?:per|\/|for each)\s*(?:customers?|clients?|accounts?|users?|seats?)|(?:average|median|avg\.?)\s+(?:customer|client|user|account)\s+revenues?)\b|(?:单(?:一|个)?客户|客户平均|每(?:个)?(?:客户|用户)|户均|人均|客均)(?:的)?\s*(?:平均)?(?:营收|收入)/i;

export function notCompanySales(text: string): boolean {
  return (revenueDelta.test(text) && !resultingLevel.test(text)) || opportunity.test(text) || contingentSale.test(text) || runRateChange.test(text) || unearned.test(text) || billings.test(text) || invoicedAmount.test(text) || inactiveRunRate.test(text) || unitRevenue.test(text);
}

const concentration = /\b(?:top|largest|biggest)[\s-]*\d|\b\d[\d,]*\s+(?:largest|biggest)\b|\b(?:customers?|clients?)\s+(?:account(?:s|ed)? for|represent(?:s|ed)?|contribute[ds]?|generated|per store)\b|(?<![目当之])前\s*\d|客户\s*(?:贡献|占(?:比|到)|合计占|的?(?:营业收入|营收|收入|销售额)(?:合计)?占)/i;
// Keep percentage markers until after clause selection. "58% of revenue
// came from 5 clients" describes a subset, unlike "£2m from 85 clients".
const attributedShare = /(?:%|per\s*cent\b|百分之\s*[\d.]+)[^\d;；。|]{0,60}(?:\b(?:from|by)\b|来自|来源于|依赖|由)[^\d;；。|]{0,16}\d[\d,.]*[^\d;；。|]{0,40}(?:customers?|clients?|客户)/i;
// A subgroup can be a coordinated list ("including 5 large and 10 small
// clients"). Stop before the next independent disclosure, not at "and".
const subgroup = /(?:\b(?:includes?|including|of which|of whom)\b|其中|(?<!不)(?:包括|包含))(?:[^;；，。|,\n.!?]|,(?=\d{3}\b)|\.(?=\d))*/gi;
// A change, a concentration measure or a non-renewing group cannot stand
// in for the current customer base, even if it carries a customer-count unit.
const customerFlow = /\b(?:net\s+)?(?:additions? of|added|gained|signed up|signed on)\s+\d[\d,]*\s+(?:(?:new|paying|enterprise|active)\s+)*(?:customers?|clients?|logos)\b|\b(?:customers?|clients?)\s+(?:did not renew|failed to renew|didn['’]t renew|make up|made up|constitute[ds]?|comprise[ds]?)\b|(?:新增|新签|净增|净减少|失去|减少)(?:了|的)?\s*(?:\d[\d,]*\s*[家位名个])?\s*(?:(?:企业|付费|签约|活跃)*客户)|客户\s*(?:未续约|未续费|没有续费|停止续费|不再续约|占(?:公司|总|本月|全部|营业|销售|当月)*(?:收入|营收|销售额))/i;
const cohort = /\b(?:interviewed|surveyed|respondents?|lost|churned|cancelled|canceled|departed|onboarded|acquired)\b|\b(?:new|churning|trial|pilot|free|lapsed|former)\s+(?:(?:paying|enterprise|business|active)\s+)?(?:customers?|clients?|logos)\b|\b(?:customers?|clients?)\s+(?:in (?:the )?pilot|on (?:a )?(?:free )?trial)\b|调研|访谈|流失|退订|解约|未付费|试用|试点|新增(?:的)?\s*(?:\d[\d,]*\s*家)?\s*(?:(?:企业|付费|签约)*客户)|客户\s*取消/i;

// Do not attach a surviving metric label to a different clause's amount.
// Preserve offsets because the growth comparison reader slices the original.
// Keep an adjoining condition with its value ("ARR $4m, if all LOIs convert").
const boundary = /([;；。|\n、]|[，,](?!\d{3}\b)(?!\s*(?:if\b|assuming\b|including\b|of which\b|not (?:yet )?(?:live|effective|activated)\b|(?:尚未|未|待)生效|若|如果|假设|含|包含|包括|其中))|\.(?=\s|$)|\s+(?:and|but|while|whereas|out of)\s+(?!not (?:yet )?(?:live|effective|activated)\b)|\bexclud(?:es?|ing)\b|不含|不包括|而实际|但实际)/i;
// Apply the same clause boundaries to each cited amount as to the uploaded
// material. A restriction may follow the figure, before the next disclosure.
export function scopedSalesMetric(metric: string | undefined, prefix: string, suffix: string) {
  if (metric !== "arr" && metric !== "mrr" && metric !== "revenue") return metric;
  const after = suffix.split(boundary, 1)[0] ?? "";
  if (metric === "revenue") return invoicedAmount.test(after) ? "billedOrContractedRevenue" : metric;
  const before = prefix.split(boundary).at(-1) ?? "";
  return inactiveRunRate.test(before + " " + after) ? "inactive_" + metric : metric;
}

function maskClauses(text: string, exclude: (part: string) => boolean): string {
  if (!exclude(text)) return text;
  const pieces = text.split(boundary);
  return pieces.map((part, i) => {
    if (i % 2) return part;
    const prior = pieces[i - 2] ?? "";
    const conditional = /^[,，]$/.test(pieces[i - 1] ?? "") && (opportunity.test(prior) || contingentSale.test(prior))
      && /(?:\b(?:if|assuming)\b|若|如果|假设)/i.test(prior) && !/(?:\b(?:[am]rr|revenue)\b|收入|客户数)/i.test(prior);
    return conditional || exclude(part) ? ";".repeat(part.length) : part;
  }).join("");
}

export function companySales(text: string): string {
  return maskClauses(text, notCompanySales);
}

export function companyCustomers(text: string): string {
  // "212 paying customers, including 5 large clients" still gives a usable
  // total. In contrast, ARR explicitly including unsigned LOIs is not usable.
  const counts = text.replace(subgroup, ";").replace(/\bwith\s+(?=\d+(?:\.\d+)?\s*(?:%|per\s*cent\b))/gi, ";");
  return maskClauses(counts, part => attributedShare.test(part) ||
    opportunity.test(part) || concentration.test(part) || cohort.test(part) || customerFlow.test(part));
}
