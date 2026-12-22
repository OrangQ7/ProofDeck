type TermScope = "current" | "assumption" | "historical" | "completed" | "excluded";
const secondary = /\b(?:secondary|tender offer|share repurchase|share buyback)\b|老股|二级转让|回购/i;
const anotherIssuer = /\b(?:competitors?|rivals?|peers?|comparable (?:company|companies|business|round)|benchmark (?:company|round)|another (?:company|startup)|third[- ]party (?:company|round))\b|竞对|竞品公司|竞争对手|可比公司|对标(?:企业|公司)|同行企业|其他公司|友商/i;
const withdrawn = /\b(?:reject(?:ed|ing)?|declined|withdrawn|withdrew|superseded|cancelled|canceled|abandoned|expired|not raising|no longer raising)\b|拒绝|否决|撤回|撤销|已作废|已失效|已取消|已放弃|不再融资|不再募资/i;
const hypothetical = /\b(?:assum(?:e|ed|es|ing|ptions?)|illustrat(?:ive|ion)|hypothetical(?:ly)?|for example|what[- ]if|example (?:terms|only)|scenario|simulation|indicative example)\b|假设|假如|假定|试算|示例|举例|模拟情景|情景推演|仅供演示/i;
const previous = /\b(?:last (?:year|round)|previously|prior|previous|preceding|historical|ago|in 20\d{2})\b|上(?:一)?轮|去年|往轮|历史(?:估值|融资)/i;
const closed = /\b(?:closed|completed|raised|secured|announced|was|were)\b|已完成|已融资|已募资/i;

/** One interpretation across profile, transaction, draft and runway. Keep numerical
 * examples available for deliberate scenario work without presenting a quote as live.
 * A semicolon can continue the same list of terms. A new sentence resets its scope. */
export function transactionClauses(text: string) {
  let carry: TermScope = "current";
  return text.split(/(?<=[;；。！？\n])|(?<=[.!?])\s+(?=\S)/).map(raw => {
    const clause = raw.trim().replace(/[;；。！？!?]$/, "");
    const fresh = /^(?:we (?:are )?raising|our (?:current |proposed )?(?:round|raise|ask)|current (?:round|pre[- ]money)|本公司|我们|当前(?:轮次|报价))/i.test(clause);
    const scope: TermScope = secondary.test(clause) || anotherIssuer.test(clause) || withdrawn.test(clause) ? "excluded"
      : hypothetical.test(clause) ? "assumption"
      : previous.test(clause) ? "historical"
      : closed.test(clause) ? "completed" : fresh ? "current" : carry;
    carry = /[;；]\s*$/.test(raw) && /money|terms?|raising|round|raise|funding|financing|估值|投前|投后|融资|募资|条款/i.test(clause)
      ? scope : "current";
    return { clause, scope };
  });
}
