/**
 * Screening prompts from issuer disclosures. No inferred default, probability,
 * valuation haircut or IC block. Use only currently shareable primary passages.
 */
type Source = { id:string; quotedText:string; materialTitle:string; locationValue:string; locationType:string };
type Prompt = {
  line: "financial" | "commercial";
  titleZh:string; titleEn:string; whyZh:string; whyEn:string; askZh:string; askEn:string;
};

const prompts = {
  doubt: {
    line:"financial", titleZh:"持续经营疑虑是否已经解除？", titleEn:"Has the going-concern uncertainty been resolved?",
    whyZh:"材料披露过持续经营疑虑。需核对报告日后资金是否已到账，不能据此认定公司已停业。",
    whyEn:"The disclosure raises going-concern uncertainty. Check funding received since the report date before assessing viability.",
    askZh:"请提供最新现金余额、到期债务表、已落实融资的到账凭证，以及未来 13 周逐周现金流预测。",
    askEn:"Please share the latest cash balance, debt maturities, evidence of funding received and a 13-week cash forecast.",
  },
  short: {
    line:"financial", titleZh:"下一笔钱到账前，现金够用吗？", titleEn:"Can cash cover operations until the next funding date?",
    whyZh:"原文所述资金可用期较短。先对齐披露日期和当前余额，再判断下一里程碑前是否有缺口。",
    whyEn:"The disclosed funding window was short. Update the reporting date and balance before assessing the gap to the next milestone.",
    askZh:"请提供最新银行余额、近三个月净现金消耗和下一笔确定回款的日期。若回款延后 30 天，哪一周会出现缺口？",
    askEn:"Please share current bank balances, three months of net cash burn and the next confirmed receipt date. When would cash run out if it slipped 30 days?",
  },
  dependent: {
    line:"financial", titleZh:"未到账的融资是否计入了现金跑道？", titleEn:"Does the runway estimate assume new funding?",
    whyZh:"融资到账是这项预测的前提。估算现有资金能用多久时，只计入可动用现金。",
    whyEn:"The projection depends on financing. Use unrestricted cash already available to estimate runway today.",
    askZh:"请分列融资已到账和未到账两种情景的月末现金余额，并附到账凭证及各月净消耗。",
    askEn:"Please show monthly closing cash with and without the financing, including settlement evidence and monthly net burn.",
  },
  termination: {
    line:"commercial", titleZh:"客户合同终止会影响多少毛利？", titleEn:"What margin is at risk from the contract termination?",
    whyZh:"原客户的收入占比不能直接当作已损失收入。停接新单和停止服务存量客户的影响不同。",
    whyEn:"Historical revenue share is not the loss. Separate the end of new sales from the run-off of existing contracts.",
    askZh:"请提供终止通知、生效日、存量合同履约安排和该客户分月收入及毛利，说明替代订单何时生效。",
    askEn:"Please share the notice, effective date, run-off terms, monthly revenue and gross profit for this account, and timing of replacement orders.",
  },
  concentration: {
    line:"commercial", titleZh:"核心客户不续约会怎样？", titleEn:"What changes if a major customer does not renew?",
    whyZh:"披露期内收入集中于少数客户。先核实合同剩余期限和毛利贡献，再估算流失影响。",
    whyEn:"Reported sales rely on a small customer group. Check remaining terms and margin contribution before estimating downside.",
    askZh:"请提供按客户拆分的收入、毛利、回款及合同到期日，并列示最大客户不续约时的现金流变化。",
    askEn:"Please share revenue, gross profit, receipts and renewal dates by customer, plus cash flow without the largest renewal.",
  },
  loi: {
    line:"commercial", titleZh:"意向金额中有多少已转为订单？", titleEn:"How much of the stated interest has converted to orders?",
    whyZh:"非约束性意向不能证明已签订单或收入。需要逐笔核实转化、交付和回款。",
    whyEn:"Non-binding interest alone establishes neither firm orders nor revenue. Reconcile conversion, delivery and cash collection.",
    askZh:"请逐笔列出意向书对应的正式采购合同、可撤销条款、交付验收记录和已收款金额，单列尚未转化部分。",
    askEn:"Please reconcile each letter of intent to executed orders, cancellation rights, delivery acceptance and cash received. Show unconverted amounts separately.",
  },
} as const satisfies Record<string, Prompt>;

type Code = keyof typeof prompts;
export type DecisionCheck = Prompt & {
  code:Code; itemKey:string; evidenceId:string; materialTitle:string; locationType:string; locationValue:string; quote:string;
};

const halted = /(?:\b(?:notice of (?:contract )?termination|contract termination|terminated|terminating|cancelled|canceled|will not renew|did not renew|non-renewal)\b|终止合同|合同终止|解约|不再续约|未续约)/i;

// Review thresholds only. Require the same clause to identify customers,
// the sales denominator and the share. Exclude receivables and vendor spend.
export function customerExposure(s:string): "termination" | "concentration" | null {
  if (!/%/.test(s) || !/(?:customer|client|客户)/i.test(s) || !/(?:revenues?|sales|ARR|收入|营收|销售额)/i.test(s)) return null;
  if (/(?:\b(?:no|none|neither|not(?! renew\b)|if|could|would|might|may (?!\d)|less than|under|below|at most|up to)\b|无单一|未超过|不超过|低于|不足|没有|若|假如|预计|目标|尚未)/i.test(s)) return null;
  // A comparative disclosure can share one denominator, e.g. 32% and
  // 18% of total sales. Use the first reported period and retain the whole series in the quote.
  const statement = s.replace(/(\d\s*%)(?:(?:\s*,\s*(?:and\s+)?|\s+and\s+)\d+(?:\.\d+)?\s*%){1,9}(?=\s+of\b)/gi, "$1");
  const share = statement.match(/(?:customers?|clients?|客户)(?:\s*(?:that|which|collectively|together|合计|共))?\s*(?:account(?:s|ed|ing)? for|represent(?:s|ed|ing)?|contribute[ds]?|generated|占(?:比|到)?|贡献)(?:\s*(?:approximately|about|over|more than|nearly|around|roughly|约|超过|了|公司|总|营业|我们的|本期|当期|收入|营收|销售额|的|为|达|[:：~]))*\s*(\d+(?:\.\d+)?)\s*%\s*(?:of\s+)?(?:(?:our|the|its|company[’']s|total|annual|consolidated|net|service)\s+)*(?:revenues?|sales|arr|营业收入|收入|营收|销售额)/i)
    ?? statement.match(/(?:客户)(?:合计|共)?(?:占|贡献)(?:比|到|了)?(?:公司|总|营业|当期|本期|销售|的)*(?:收入|销售额|营收|ARR)(?:的|比例|为|约|超过|达|[:：\s])*(\d+(?:\.\d+)?)\s*%/i)
    ?? statement.match(/(\d+(?:\.\d+)?)\s*%\s*(?:of\s+)?(?:(?:our|the|its|total|annual|net|consolidated)\s+|的|公司|总|营业)*(?:revenues?|sales|arr|收入|营收|销售额)\s*(?:(?:comes?|came|is|was|were|derived|generated|attributable)\s+)*(?:from|by|to|来自|由|来源于)\s*(?:our |a |the |one |两家|[一二三四五]|two |three |four |five |top |largest |single |major |enterprise |paying |前|大|单一|一个|一家|家|个|位|名|主要|核心|\d{1,5}\s*){0,6}(?:customers?|clients?|客户)/i);
  if (!share) return null;
  const pct=Number(share[1]);
  if (pct>100 || pct<20) return null;
  if (halted.test(s)) return "termination";
  // Limit the count to the customers attached to this share, not another
  // figure in the sentence. "Customers" alone may mean the whole customer base.
  const customer = statement.slice(0,share.index!+share[0].length).split(/(?:customers?|clients?|客户)/i).at(-2)?.trimEnd() ?? "";
  if (/(?:\b(?:one|single|largest|a|1)(?: (?:major|partner|key|enterprise))?|最大|单一|一家|一个|第[一1]大)$/.test(customer.toLowerCase()))
    return "concentration";
  if (!/(?:\b(?:[2-5]|two|three|four|five)(?: (?:largest|major|enterprise|paying))?|(?:^|[^\d])(?:[2-5二三四五])\s*(?:家|个|位|大|名)?)$/i.test(customer)) return null;
  return pct >= 40 ? "concentration" : null;
}

const financingRunway = /(?:\b(?:after|following|assuming|including|with|upon|subject to|if|contingent on|dependent on|combined with)\b.{0,58}(?:financ(?:ing|e)|capital rais|new capital|fundraising|funding|round|offering proceeds|proceeds (?:of|from)|investment closes)|(?:post[- ](?:raise|money|financing|round|funding))\b|(?:本轮|若|如|预计|假设|待|完成|包含|计入).{0,12}(?:融资|募资|募集资金|新资金)|(?:融资|募资|资金到账)后)/i;
export function conditionalRunway(s:string) {
  if (/(?:\b(?:without|excluding|not (?:including|dependent)|proceeds (?:already )?received|funds (?:have been |were )?received)\b|不含|不计入|不依赖|已(?:经)?到账|已完成融资)/i.test(s)) return false;
  return financingRunway.test(s);
}
const runway = /(?:\brunway\b|fund operations|fund our operations|cover (?:our )?(?:operations|expenses)|support operations|cash will last|现金跑道|(?:现金|资金)(?:仅|还|只)?(?:能|可)?(?:支撑|支持|维持|撑))/i;
// Read complete durations before testing the threshold. A fractional phrase
// such as "six and a half" must not be mistaken for six or for one half.
const shortDuration = /(?<![\d.,十百千万])(?:\b(?:[0-5]|one|two|three|four|five)(?: and (?:one[- ]|a )half)?|[0-5](?:\.\d+)?|6(?:\.0+)?|\bsix|[一二三四五六])\s*(?:\([^()]{1,28}\)\s*)?(?:months?\b|个月|月)/gi;

function shortRunway(s:string) {
  for (const m of s.matchAll(shortDuration)) {
    const before = s.slice(0,m.index).trimEnd();
    const after = s.slice(m.index! + m[0].length);
    if (/(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)[- ]?$/i.test(before)) continue;
    if (/(?:\b(?:at least|over|more than|exceeds?|additional|extended by|increase[ds]? by|grew from|from \d+ to|past|(?<!will )last|previous)\b|不少于|至少|超过|延长|新增|过去|近)$/i.test(before)) continue;
    if (/^\s*(?:of (?:cash )?runway|的?现金跑道)/i.test(after)
      || runway.test(before.split(/[,，]|\d+\s*(?:months?\b|个月)/i).at(-1) ?? "")) return true;
  }
  return false;
}

function classify(s:string): Code[] {
  const matches:Code[]=[];
  if (/^(?:whether|can you|could you|please confirm|does |what |how |是否|能否|请确认|若出现)/i.test(s)) return matches;
  if (/(?:substantial doubt|material uncertainty|重大(?:疑虑|不确定性|疑问))/i.test(s) && /(?:going[- ]concern|持续经营)/i.test(s)
    && !/(?:\bno (?:such )?(?:substantial doubt|material uncertainty)|does not raise|did not raise|would raise|may raise|could raise|(?<!not )(?<!never )(?:was|been|is|has|have|were) (?:successfully )?(?:alleviated|resolved|removed|mitigated)|(?:不再存在|不存在|无重大|并无|已消除|已解除|已缓解))/i.test(s)) matches.push("doubt");
  if (runway.test(s) && /\bmonths?\b|个月|\d月/i.test(s)) {
    if (conditionalRunway(s)) matches.push("dependent");
    else if (shortRunway(s)) matches.push("short");
  }
  const customer=customerExposure(s);
  if (customer) matches.push(customer);
  if (/(?:non[- ]?binding|not (?:legally )?binding|无约束力|不具(?:有)?(?:法律)?约束力|非约束性)/i.test(s)
    && /(?:letters? of intent|\bLOIs?\b|purchase orders?|pre[- ]?orders?|意向(?:书|订单)|预订单)/i.test(s)
    && /(?:[$£€¥]|\d+\s*(?:万|亿|元)|customers?|clients?|sales|order (?:pipeline|book|backlog)|purchase|buyer|客户|销售|采购|订单储备)/i.test(s)
    && !/(?:\b(?:no|acquisition|merger|investor|financing|superseded|converted into binding|replaced by)\b|收购|并购|融资|已全部转|已转为|没有|未签署)/i.test(s)) matches.push("loi");
  return matches;
}

// One primary question per subject. Do not count the same disclosure twice or
// let a generic concentration check bury a disclosed termination.
export function decisionChecks(sources:Source[]): DecisionCheck[] {
  const found=new Map<Code,DecisionCheck>();
  for (const e of sources) {
    const text=e.quotedText.normalize("NFKC").replace(/\s+/g," ");
    if (!/(?:%|concern|持续经营|binding|约束|runway|operations|cash will last|expenses|跑道|现金|资金)/i.test(text)) continue;
    for(const sentence of text.split(/(?:[。；;!?！？]|\.(?=\s|$))/)) {
      const s=sentence.trim();
      for (const code of classify(s)) {
        if (found.has(code)) continue;
        found.set(code,{code,...prompts[code],itemKey:"review:"+code+":"+e.id,evidenceId:e.id,
          materialTitle:e.materialTitle,locationType:e.locationType,locationValue:e.locationValue,
          quote:s.length<=260 ? s : s.slice(0,257)+"…"});
      }
    }
  }
  if (found.has("termination")) found.delete("concentration");
  return (Object.keys(prompts) as Code[]).flatMap(code=>found.has(code)?[found.get(code)!]:[]);
}
