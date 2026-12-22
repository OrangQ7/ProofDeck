import type { Finding } from "./analyst-validation.js";
import type { ReviewMode } from "./analyst-tools.js";

// These tests are vetoes for recognizable errors, never a positive score.
// The separate reviewer still needs to check the economics and the sources.
const modes=new Set(["thesis","challenge"]);
const mechanism = /订阅|续费|复购|采购|转化|回款|收款|到账|结算|订单|履约|试点|付款|单价|报价|单位|出货|交付|使用量|销量|收费|提价|降价|客单|租金|定价|交易|许可|抽成|佣金|广告|支付|流失|留存|分成|返点|毛利|应收|成本|费用|加价|溢价|库存|盈利|现金|验收|合同|续约|付费|补贴|折扣|返利|产能|利用率|临床|审批|渠道|份额|服务费|计费|签约|\b(?:subscrip\w*|recurring|invoic\w*|retention|paid|pay\w*|contract\w*|order\w*|renew\w*|churn\w*|cohort\w*|backlog|deposits?|pilot\w*|trial\w*|production|volume|receipt\w*|cost\w*|licen[sc]\w*|unit\w*|cash|margin\w*|pric\w*|discount\w*|deliver\w*|ship\w*|sale\w*|moneti[sz]\w*|usage|conversion\w*|convert\w*|capacity|utili[sz]ation|fees?|take rate|commission\w*|receivable\w*|bill\w*|profit\w*|payer\w*|collect\w*|booking\w*|arr|mrr|repeat\w*|inventory|rebates?|supply|supplier\w*|reimburse\w*|approv\w*)\b/i;
const observable = /流水|发票|合同|对账|账龄|台账|明细|记录|清单|底稿|报表|报表附注|银行|凭证|竞标|清册|日志|原始数据|样本|批次|客户访谈|逐笔|逐单|单据|审计|工单|名单|账单|报价|保单|回单|总账|登记簿|名单|销售额|退货|订单|客群|转化率|回款|续约|流失|成本|折扣|毛利|单价|月活|净价|留存|交付|产量|付费|续费|用量|发货|实收|复购|\b(?:ledger\w*|invoices?|contracts?|record\w*|filings?|statements?|orders?|bills?|logs?|receipts?|receivables?|collections?|cash flow|registers?|reports?|schedules?|cohorts?|payments?|renewals?|churn|margin\w*|refund\w*|volume|retention|unit\w*|paid|samples?|settlements?|costs?|prices?|usage|conversion|interviews?|quotes?|bids?|activation\w*|pipeline|deliveries|shipments?|bank|rosters?|breakdown|ageing|aging|pricing|data room|tenders?|proceeds)\b/i;
const change = /若|如果|一旦|假如|即使|除非|当.+时|仍|不足|无法|未能|恶化|下滑|下降|转负|低于|高于|扭转|回升|反转|减少|恢复|不再|减弱|削弱|推翻|撤回|证伪|反驳|打消|消除|改善|收窄|动摇|不成立|低迷|弱化|缓解|\b(?:if|unless|when|without|would|could|despite|falls?|rises?|drops?|declin\w*|fail\w*|weaken\w*|rebut\w*|refute\w*|falsif\w*|revers\w*|undermin\w*|invalidat\w*|lower|higher|reduc\w*|improv\w*|recover\w*|below|above|stalls?|worsen\w*|counter\w*|deteriorat\w*|miss\w*|reconsider\w*)\b/i;
const certainty=/无法(?:被)?替代|不可替代|无法复制|无法超越|不会流失|永远领先|没有竞争对手|(?:拥有|形成|建立|具备|证明|构成|验证了?|确立|有了|是)(?:了|公司|其|持续的|显著的|强大的|牢固的|长期的|稳固的|坚固的|深厚的|持久的|强|较强的|明显的|坚实的|可持续的|深)?(?:护城河|[^\s。，；]{0,5}竞争优势|定价权|壁垒)|\b(?:lock(?:s|ed)? (?:clients?|customers?|buyers?|users?) (?:in|into)|unassailable|irreplaceable|unbeatable|cannot be replicated|no (?:real )?competitors?|guarantee[sd]? (?:retention|renewals?)|(?:has|enjoys?|giving|confers?|ensures?|creates?|demonstrates?|establishes?|proves?|provides?|forms?|gives?|guarantees?|is|built|secures?) (?:it |the company )?(?:a |an )?(?:durable |strong |sustainable |lasting |defensible |clear |long.term |deep |unique |enduring )?(?:moat|competitive (?:edge|advantage|moat)|pricing power|barrier to entry))\b/i;
const comparison=/赢单|丢单|中标|竞标|投标|竞品报价|替代方案|切换成本|迁移成本|换供应商|更换供应商|转换成本|排他协议|竞对报价|\b(?:switching costs?|cost of switching|win rates?|wins? and losses|competitive bids?|tenders?|rival quotes?|head.to.head|replacement cost|lost deals?|exclusive (?:agreement|contract)s?|migration costs?|price premium)\b/i;
const namedPlan=/计划|预计|预测|试点|试用|拟(?:于|在|通过|提供|推出|收费)|目标|意向|尚未|正在洽谈|未签署|\b(?:plans?|planned|expects?|intends?|proposed|targets?|pilot\w*|trial\w*|non.binding|letters? of intent|forecast\w*|not yet|unpaid|free of charge)\b/i;
const assured=/已(?:经)?(?:实现|产生|带来|形成|收到|贡献|转为|转化为|取得|转成|获得).{0,9}(?:付款|实收|收入|现金|回款|付费)|已(?:经)?(?:回款|付款|变现)|\b(?:is (?:already )?generating|has (?:already )?(?:generated|converted|collected)|already (?:pays|paid)|has (?:been )?paid|is paid|are paying|is monetized|produces?|generates?) (?:\w+ ){0,3}(?:cash|revenue|payments?|sales)\b/i;
const money=/实收|已付款|已收款|确认收入|营收|回款|销售收入|实现收入|收到货款|\b(?:paid|payments? received|revenue (?:was|grew|reached|of)|collected|settled|cash received|sales of|recognized revenue)\b/i;
const ignoresEvidence=/无法推翻|不会改变.{0,8}判断|不论.{0,15}都|无论.{0,15}都|任何结果都|没有.{0,9}能(?:够)?推翻|nothing (?:can|could|would)|no (?:result|evidence|outcome) (?:can|could|would)|regardless of (?:results?|outcome)|cannot be (?:falsified|disproved)/i;
const limited=/并非|不能|无法(?:证明|确认|断言|判断)|未必|未证明|难以|不足|尚不|是否|有待|待核实|还需|不等于|没有证据|可能|假如|如果|若|[?？]|\b(?:not|no evidence|cannot (?:infer|establish|conclude|claim)|doesn.t|unclear|unknown|unproven|unverified|may|might|could|whether|if|unless|would|hypothes\w*)\b/i;

const normalize=(v:string)=>v.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,"");
const operations=/工时|工单|吞吐量|产出|稼动率|周转|动销|退单|退货|退款|坏账|损耗|客流|坪效|转诊|运力|工期|返工|工序|\b(?:hours?|overtime|travel time|lead times?|cycle times?|utili[sz]ation|service visits?|returns?|sell.through|stockouts?|turnover|waste|throughput|rework|yield|loss rates?|refunds?|outages?|retailer\w*|downtime|footfall|approvals?)\b/i;
const records=/交易笔数|流量表|利润率|调节表|股权薪酬|股数|重组费用|资金承诺|实际到账|现金消耗|现金流|薪酬明细|付款审批|结算日期|预约|就诊|就诊量|日历|出入库|排班|考勤|结算|客户名单|成本表|登记表|保留率|工时|租约|服务费|验收|签收|出勤|\b(?:appointments?|completed visits?|bookings?|timestamps?|billed|remittance advice|reconciliations?|stock.based compensation|credit notes?|debit notes?|sell.through|payroll|timesheets?|tickets?|certificates?|datasets?|balance sheets?|refunds?|remittances?|return rates?|dispatch|purchase history|bank credits?|attendance)\b/i;
const orderClaim=/已(?:经)?(?:获得|取得|签下|锁定|拿到|签订|接到|确认|构成|形成|转为|转化为).{0,9}订单|订单(?:已|均已)(?:落实|锁定|确认|签订)|\b(?:secured|signed|won|confirmed|binding|firm|received) (?:\w+ ){0,3}orders?\b|\borders? (?:\w+ ){0,4}(?:secured|signed|confirmed|booked|binding|won|received)\b/i;
const billClaim=/已(?:经)?(?:全部|全额|实际|悉数)?(?:到账|收回|回款|收款|收到(?:全部)?货款|结清)|均已付清|\bpaid in full\b|\b(?:already collected|has collected|have collected|cash (?:has been |was )?(?:received|collected)|collected in full|settled in full|received (?:the )?cash|fully paid)\b/i;
const accrual=/确认(?:的)?[^，。；]{0,12}收入|收入确认|运费收入|付款审批|应收|回款滞后|后续结算|账期|赊销|后付|尚未(?:结算|收款)|\b(?:recognis\w*|recogniz\w*|accru\w*|receivables?|uncollected|outstanding|invoic\w*|unpaid|later period|payment terms|on credit)\b/i;
const paidClaim=/(?:注册|试用|免费|活跃).{0,14}(?:都是|均为|已成|已转|均已|就是|全部|全是).{0,8}(?:付费|付款)|\b(?:all|every|each) (?:\w+ ){0,4}(?:paying|paid|pays?)\b|\b(?:registrations?|sign.ups?|registered \w+|users?|trialists?) (?:are|became|count as) (?:all )?(?:paid|paying)\b/i;
const unbilled=/免费|注册|试点|试用|未付费|活跃用户|\b(?:free|unpaid|registrations?|registered|register|sign.ups?|trial\w*|pilot\w*|active users?)\b/i;
const workerScope=/考勤|出勤|员工满意|员工人数|出勤率|年假|\b(?:absenteeism|staff attendance|employee satisfaction|office occupancy|staff morale)\b/i;
const laborEconomics=/人工|工时|员工|人力|出勤|排班|产能|劳动|雇员|\b(?:staff|labou?r|worker\w*|employee\w*|workforce|absen\w*|capacity|overtime|shift\w*)\b/i;

// Check each asserted conversion separately. An unrelated risk or a conditional
// second sentence does not validate an earlier statement of completed sales.
function conversionIssue(text:string,quotes:string[]){
  const evidence=quotes.join(" ");
  if(orderClaim.test(text) && namedPlan.test(evidence) &&
    !quotes.some(q=>orderClaim.test(q)&&!namedPlan.test(q)))return "depth_unproven_order";
  if(billClaim.test(text) && accrual.test(evidence) && !quotes.some(q=>billClaim.test(q)&&
    !/未|尚无|\b(?:not|no|never|if|unless)\b/i.test(q)))return "depth_unproven_payment";
  if(paidClaim.test(text) && unbilled.test(evidence) && !quotes.some(q=>paidClaim.test(q) && !/\bnot\b|未|并非/i.test(q)))return "depth_unproven_payer";
}
// A decision test can be stated in the analysis or the verification step.
// "If X, keep watching" alone does not specify a reversal of the thesis.
// Rejecting an invoice or withdrawing an order is not a change of stance.
const reversal=/转为不投|停止推进|不再成立|不成立|无法成立|不予投资|不应投资|(?:判断|论点|假设|逻辑)失效|\b(?:walk away|breaks? the thesis|no longer holds?)\b/i;
const changeOfPosition=/(?:撤回|放弃|推翻|否定|否决|证伪|下调|削弱)(?:[^。！？；，,]{0,42}(?:判断|论点|假设|假说|逻辑|结论|评级|预期|投资|建议|估值|观点|主张)|(?=[。！；，,]|$))|\b(?:reject|withdraw|abandon|invalidate|reconsider|falsify|reverse|downgrade|disprove|undermine|overturn|pass on|drop)\b(?:(?:\s+[\w-]+){0,8}\s+(?:thesis|case|assumption|hypothesis|view|premise|recommendation|investment|deal|valuation|decision|conclusion|rating|position|forecast|conviction)\b|(?=\s*(?:[.,;!]|$|if\b|when\b|unless\b)))/i;
const deferred=/(?:是否|要不要|能否|需不需要).{0,12}(?:撤回|放弃|推翻|否定|否决|证伪|下调|停止推进)|\b(?:whether|decide if|should we|would we|do we|might we)\b[^.;!?]{0,38}\b(?:reject|withdraw|abandon|reverse|downgrade|drop|invalidate|reconsider)\b/i;
const vagueTrigger=/(?:若|如果|当|一旦)(?:情况|情形|条件|局势|形势|事情|状况)(?:发生|有|出现|有所)?(?:变化|改变|变动|恶化)|\b(?:if|when)\s+(?:things|conditions|circumstances|the situation)\s+change\b/i;
const deniedReversal=/(?:无需|不会|不应|不能|不可|不必|不|未|并未)(?:再|因此|据此|会|足以|能)?(?:撤回|放弃|推翻|否定|否决|证伪|下调|停止推进)|\b(?:not|never|cannot|won't|wouldn't|doesn't)\s+(?:\w+\s+){0,2}(?:reject|withdraw|abandon|invalidate|falsify|reconsider|reverse|undermine|downgrade|drop|overturn|disprove|walk away|pass on)\b/i;
const trigger=/若|如果|一旦|假如|除非|当.+时|未能|仍未|无法|下降|下滑|恶化|低于|高于|不足|转负|减少|走弱|不及|未达|落后|超出|连续|持续|超过|流失|失败|违约|未通过|未获|\b(?:if|unless|when|without|fails?|falls?|declin\w*|below|above|drops?|miss\w*|worsen\w*|deteriorat\w*)\b/i;
// A concrete reversal of the projected benefit is also a decision test.
const economicReversal=/\b(?:no|without)\s+(?:net\s+|additional\s+)?(?:margin|profit|cash flow|cost|efficiency|productivity)\s+(?:gains?|improvements?|savings?|benefits?)\b|成本(?:却|反而|反|不降反)(?:上升|升|增加|提高)|(?:没有|未能|无法)(?:带来|实现|产生)?(?:预期|任何)?(?:节省|降低成本|改善毛利)/i;
function hasDecisionTest(analysis:string,verify:string){
  // Keep a complete decision rule in one field. A generic verification
  // question cannot supply the missing trigger of an unconditional verdict.
  if(deniedReversal.test(analysis+" "+verify))return false;
  return [analysis,verify].some(field=>field.split(/[。；;！!]|\.\s+/).some(s=>
    trigger.test(s) && !deferred.test(s) && !vagueTrigger.test(s) && !/[？?]/.test(s) &&
    (reversal.test(s)||changeOfPosition.test(s)||economicReversal.test(s))));
}

export function depthIssue(f:Finding, mode:ReviewMode, peers:Finding[]=[]):string|undefined {
  const {analysis,verify,kind}=f;
  if(kind==="gap")return;
  const evidence=f.sources.map(s=>s.quote).join(" ");
  for(const clause of analysis.split(/[。；;!！]|\.\s+|，(?:而|但)|\b(?:but|however)\b/i)){
    if(limited.test(clause))continue;
    const bad=conversionIssue(clause,f.sources.map(s=>s.quote));
    if(bad)return bad;
    if(certainty.test(clause) && !comparison.test(evidence))return "depth_unsupported_moat";
    if(assured.test(clause) && namedPlan.test(evidence) && !money.test(evidence))return "depth_unproven_payment";
  }
  if(!modes.has(mode))return;
  if(ignoresEvidence.test(analysis+" "+verify))return "depth_not_falsifiable";
  if(peers.some(p=>p!==f && normalize(p.analysis)===normalize(analysis)))return "depth_repeated_reasoning";
  if(!(observable.test(verify)||records.test(verify)) || normalize(verify).length<6)return "depth_unspecific_check";
  if(workerScope.test(analysis+" "+verify) && !laborEconomics.test(evidence))return "depth_unrelated_check";
  if(!mechanism.test(analysis) && !comparison.test(analysis) && !operations.test(analysis))
    return kind==="falsifier"||kind==="rebuttal"?"depth_not_falsifiable":"depth_no_mechanism";
  if(kind==="falsifier" && !hasDecisionTest(analysis,verify))return "depth_not_falsifiable";
  if(kind==="rebuttal" && !change.test(analysis))return "depth_not_falsifiable";
  if(kind==="rebuttal" && /挤压|恶化|下滑|亏损|拖累|下跌|承压|erode|deteriorat|declin|worsen/i.test(analysis) &&
    !/缓解|收窄|抵消|降低|改善|收回|覆盖|回升|反转|减轻|不再|避免|消除|撤回|推翻|修复|不足以|停止|恢复|转正|未出现|反驳|下降幅度|未必|reduce|offset|weaken|recover|counter|rebut|narrow|reverse|would not|no longer|restore|improve|mitigate/i.test(analysis))
    return "depth_not_falsifiable";
}

export const depthFix:Record<string,string>={
  depth_unproven_order:"Qualification or expected orders are not signed orders. Name the required evidence.",
  depth_unproven_payer:"Separate registrations, users and completed paid transactions.",
  depth_unrelated_check:"Test the original economic mechanism using a related metric or business record.",
  depth_unsupported_moat:"Cite a direct comparison or say what switching, pricing or win/loss evidence is missing.",
  depth_unproven_payment:"Separate plans or free use from confirmed payments and receipts.",
  depth_no_mechanism:"Relate one disclosed operating driver to its commercial or cash consequence.",
  depth_unspecific_check:"Name a specific record and the observable result to inspect.",
  depth_repeated_reasoning:"Give this section its own role. Do not repeat another section.",
  depth_not_falsifiable:"In one sentence, state a measurable trigger and which thesis, assumption or investment decision it reverses at the next comparable event. Name the record to check.",
};

// A useful hypothesis can survive while some questions are open. Flag a
// missing comparison or observation window separately from hard factual errors.
export function openQuestions(mode:ReviewMode, findings:Finding[]){
  if(!modes.has(mode)||!findings.length)return [];
  const open:string[]=[];
  const text=findings.map(f=>f.analysis+" "+f.verify).join("\n");
  const counter=findings.filter(f=>f.kind==="rebuttal" || f.kind==="falsifier")
    .map(f=>f.analysis+" "+f.verify).join("\n");
  if(mode==="thesis" && !comparison.test(text) &&
    !/竞争对手|替代品|竞品|更换成本|转投|改用|锁定效应|竞标|替换成本|\b(?:substitutes?|rivals?|competitors?|competitive pricing|switching|lock.in|lost bids?)\b/i.test(text))
    open.push("alternatives");
  if(!/(?:下(?:一|个|一个|一轮|轮|次|批|季度)|未来|接下来|后续|同期|可比季度|可比月份|可比年度|全面上线|每个|连续|可比期|到期时|季末|期后|交付后|验收时|续约时|上线后|到期日|结束后|里程碑)|\b(?:next|consecutive|following|comparable periods?|post.season|at (?:renewal|delivery|expiry|maturity|acceptance)|before|after|within|until|by the end of|milestone)\b/i.test(counter))
    open.push("horizon");
  return open;
}
