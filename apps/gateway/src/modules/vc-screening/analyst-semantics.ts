/**
 * Guard specific, falsifiable statements. Word matches alone cannot establish
 * entailment. Unrecognized statements still need independent review.
 */
const prospects = /\b(?:forecast(?:s|ed)?|anticipat(?:e|es|ed|ing)|guidance|project(?:s|ed|ion)|we project|expect(?:s|ed)?|target(?:s|ed)?|outlook|budget(?:s|ed)?|plan(?:s|ned)? to|intend(?:s|ed)? to|will)\b|预期|预计|预测|指引|目标|预算|计划|有望|拟于|拟在|拟实现|拟签|拟收|将于|将达|将实现/i;
const qualified = /是否|能否|无法|不能认定|不足以|不应|未必|不能确认|不代表|并非证明|尚待|还需|待(?:确认|核实|验证)|未(?:确认(?!收入)|证实|证明|披露)|尚不明确|暂无证据|或许|可能|假设|如果|若|一旦|疑问|[?？]|\b(?:whether|if|may|might|could|would|unclear|unconfirmed|unknown|hypothesis|possibly|cannot confirm|no evidence|not (?:confirmed|disclosed|verified|known)|does not (?:confirm|show|prove|establish))\b/i;

export function projected(text: string) {
  return prospects.test(text.replace(/(?:超过|高于|低于|超出|不及|vs\.?|above|below|beat|exceed(?:ed|s)?)\s*(?:the |our |此前|原)?(?:预期|指引|guidance|forecast|expectations)/gi,""));
}

export function tentative(text: string) {
  return qualified.test(text);
}

// Scope a qualification to its own clause. An unrelated "still unclear" in
// the next sentence cannot make an otherwise categorical assertion safe.
function clauses(text: string) {
  return text.normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g,"$1")
    .split(/[。;!\n]|\.\s+|(?<=\?)/)
    .flatMap(sentence => /\?/.test(sentence) || /^\s*(?:如果|若|假设|一旦|if\b)/i.test(sentence)
      ? [sentence] : sentence.split(/,|\b(?:but|however|whereas)\b|但(?:是)?|然而/i))
    .filter(Boolean);
}
function either(...patterns: RegExp[]) {
  return new RegExp(patterns.map(p=>p.source).join("|"),"i");
}

const events = [
  {
    name:"approval",
    subject:/批准|许可|获批|批文|\b(?:approvals?|permits?|licen[cs]es?)\b/i,
    positive:either(
      /已(?:经)?(?:获批|通过审批|(?:获得|取得|拿到|获取)(?:了)?[^，。；]{0,12}(?:批准|批文|许可))|许可(?:证)?已(?:获批|下发|生效)/,
      /\b(?:received|obtained|granted|secured) (?:its |a |the )?(?:regulatory |production |manufacturing )?(?:approval|licen[cs]e|permit)\b|\b(?:application|permit|licen[cs]e) (?:was|is|has been) approved\b/,
    ),
    negative:either(
      /(?:未|没有|未能)(?:获批|通过审批|(?:获得|取得|拿到|获取)(?:任何)?[^，。；]{0,12}(?:批准|批文|许可))|许可(?:证)?(?:尚未|未)(?:获批|下发|生效)|审批(?:仍)?在途/,
      /\b(?:not|never) (?:yet )?(?:received|obtained|granted|secured) (?:its |a |any |the )?(?:regulatory |production |manufacturing )?(?:approval|licen[cs]e|permit)\b|\b(?:approval|permit|licen[cs]e) (?:is |remains )?(?:pending|denied|revoked)\b/,
    ),
  },
  {
    name:"revenue",
    subject:/收入|营收|\b(?:revenues?|sales)\b/i,
    positive:either(
      /已(?:经)?(?:有|实现|确认|形成|取得|产生|录得)了?(?:稳定|持续|可重复|经常性|实际|的|总|广告|订阅|营业)*(?:收入|营收)|(?:收入|营收)已经?(?:实现|确认|产生|入账)/,
      /\b(?:has|generates?|generated|recognized|earned|recorded|reported) (?:already )?(?:steady |recurring |stable |advertising |subscription |positive |any )*revenues?\b(?! growth)/,
      /\brevenues? (?:was|has been|is) (?:already )?(?:recognized|generated)\b/,
    ),
    negative:either(
      /尚无(?:已确认的)?(?:广告|营业)?收入|(?:未|没有|暂无|无任何)(?:曾|能)?(?:实现|产生|取得|录得|确认)?(?:任何|广告|营业|总)*(?:收入|营收)(?!增长)/,
      /(?:收入|营收)(?:尚未|未曾|没有|并未)(?:实现|确认|产生|入账)|(?:营收|收入)(?:为|是)?\s*(?:零|[$¥£€]?\s*0(?:\.0+)?(?!\d|\.\d))/,
      /\b(?:no|zero|without) (?:advertising |subscription |operating )?revenues?\b(?! growth)|\bno sales since inception\b/,
      /\bnot (?:yet )?(?:recognized|generated|earned|recorded|reported) (?:any |advertising |subscription )*revenues?\b|\brevenues? (?:was|has|is) not (?:yet )?(?:been )?(?:recognized|generated)\b/,
      /[$¥£€]\s*0(?:\.0+)?\s+(?:in )?(?:total )?revenues?\b|\brevenues? (?:was |of )?[$¥£€]\s*0(?:\.0+)?(?!\d|\.\d)/,
    ),
  },
  {
    name:"profit",
    subject:/盈利|利润|亏损|\b(?:profit(?:s|able|ability)?|loss|net income)\b/i,
    positive:either(
      /已经?(?:实现|开始|保持|持续)?了?(?:稳定|持续)?盈利|扭亏为盈/,
      /\b(?:is|was|became|has become|remains?) (?:now |already )?profitable\b|\b(?:achieved|reached) profitability\b/,
    ),
    negative:either(
      /(?:未|没有|不能)(?:能|实现|开始|达到)?盈利|仍然?亏损/,
      /\b(?:not|never) (?:yet )?(?:been |become )?(?:profitable|achieved profitability|reached profitability)\b|\b(?:unprofitable|loss[- ]making)\b/,
    ),
  },
  {
    name:"contract",
    subject:/合同|协议|签约|\b(?:contracts?|agreements?)\b/i,
    positive:either(
      /已经?(?:签约|(?:签署|签订|签下)了?(?:正式|有约束力的)?(?:协议|合同))|(?:协议|合同)已经?(?:签署|签订|生效)/,
      /\b(?:signed|entered into|executed) (?:a |an |the )?(?:binding |definitive )?(?:contracts?|agreements?)\b|\b(?:contract|agreement) (?:was|is|has been) signed\b/,
    ),
    negative:either(
      /(?:未|没有)(?:正式)?(?:签约|(?:签署|签订|签下)(?:任何)?(?:正式|有约束力的)?(?:协议|合同))|(?:协议|合同)(?:尚未|未|没有)(?:签署|签订|生效)/,
      /\b(?:not|never) (?:yet )?(?:signed|entered into|executed) (?:a |an |any |the )?(?:binding |definitive )?(?:contracts?|agreements?)\b|\bno (?:binding |definitive )?(?:contracts?|agreements?)\b/,
      /\b(?:contract|agreement) (?:was|is|has) not (?:yet )?(?:been )?signed\b/,
    ),
  },
  {
    name:"collection",
    subject:/回款|款项|收款|货款|现金|\b(?:payments?|collected|cash|receipts?)\b/i,
    positive:either(
      /已经?(?:完成|收到|实现)?(?:客户)?(?:回款|货款)|(?:回款|货款|款项)已经?(?:收到|到账|收回)/,
      /\b(?:received|collected) (?:the |customer )?(?:payments?|cash)\b|\bpayments? (?:was|is|has been) received\b/,
    ),
    negative:either(
      /(?:未|没有)(?:完成|收到|实现)?(?:任何|客户)?(?:回款|货款)|(?:回款|货款|款项)(?:尚未|未|没有)(?:收到|到账|收回)/,
      /\b(?:not (?:yet )?(?:received|collected) (?:the |any |customer )?payments?|payments? (?:was|is|has) not (?:yet )?(?:been )?received|no payments? (?:was |has been )?received)\b/,
    ),
  },
];

const causes = [
  /提价|降价|价格|售价|定价|\b(?:prices?|pricing)\b/i,
  /销量|销售量|交付|出货|放量|\b(?:volumes?|deliveries|shipments?|units sold)\b/i,
  /产品组合|产品结构|车型组合|产品的收入占比|\b(?:sales|product|vehicle|model) mix\b|products with relatively lower margins/i,
  /流失|续约|续费|留存|\b(?:churn|renewals?|retention)\b/i,
  /降本|成本|费用|\b(?:costs?|expenses?)\b/i,
  /营销|投放|广告|\b(?:marketing|advertising)\b/i,
  /收购|并购|\b(?:acquisitions?|mergers?)\b/i,
];
const outcomes = [
  /收入|营收|\b(?:revenues?|sales)\b/i,
  /利润率|毛利率|\bmargins?\b/i,
  /净利|净亏损|盈利|\b(?:profits?|net income|net loss|profitability)\b/i,
  /现金流|\bcash flow\b/i,
];
const causal = /\b(?:caused|drove|led to|resulted in)\b|导致|推动了?|驱动了?/i;
const attributed = /\b(?:driven by|caused by|due to|attribut(?:able|ed) to|resulted from|because of|thanks to)\b|归因于|源于|得益于|主要来自/i;
function causalLink(text: string) {
  if (/并非|并未|没有|未能|不能|并不|未导致|未推动|\b(?:not|never|no)\b/i.test(text)) return;
  const by = text.match(attributed);
  if (by) return {cause:text.slice(by.index! + by[0].length), effect:text.slice(0,by.index)};
  const action = text.match(causal);
  if (action) return {cause:text.slice(0,action.index), effect:text.slice(action.index!+action[0].length)};
  const active = text.match(/\battribut(?:e|es|ed) (.{1,60}?) to (.+)/i);
  if (active) return {cause:active[2]!,effect:active[1]!};
}

function trend(s: string) {
  const up = /增长|增加|上升|回升|提价|\b(?:grew|growth|rose|higher|increase[ds]?)\b/i.test(s);
  const down = /下滑|下降|减少|降低|降价|\b(?:fell|lower|decline[ds]?|decrease[ds]?)\b/i.test(s);
  return Number(up)-Number(down);
}
function causalIssue(claims: string[], disclosed: string[]) {
  const explanations = disclosed.map(causalLink).filter(e=>e!==undefined);
  return claims.some(claim=>{
    const link = causalLink(claim);
    if (!link?.cause) return false;
    const topics = causes.filter(re=>re.test(link.cause));
    const effect = outcomes.find(re=>re.test(link.effect));
    // A reason cited for revenue growth cannot explain a margin change.
    // Missing context at an excerpt boundary remains for independent review.
    return !explanations.some(e=>
      (!effect || !outcomes.some(re=>re.test(e.effect)) || effect.test(e.effect)) &&
      trend(link.effect)*trend(e.effect)!==-1 &&
      topics.every(topic=>topic.test(e.cause)));
  });
}

export function semanticIssue(analysis: string, contexts: string[]): string | null {
  const asserted = (s:string)=>!tentative(s) && !projected(s);
  const claims = clauses(analysis).filter(asserted);
  const evidence = contexts.flatMap(clauses);
  const disclosed = evidence.filter(asserted);
  for (const event of events) {
    const state = (s: string) => event.negative.test(s) ? -1 : event.positive.test(s) ? 1 : 0;
    for (const claim of claims) {
      const said = state(claim);
      if (!said) continue;
      const cited = disclosed.map(state);
      if (cited.includes(said)) continue;
      if (cited.includes(said === 1 ? -1 : 1)) return event.name==="revenue" && said>0 ? "no_revenue" : "negation_mismatch";
      // A plan to sign, receive payment or turn profitable is not a receipt.
      const related = evidence.filter(s=>event.subject.test(s));
      if (related.length && related.every(projected)) return "forecast_as_actual";
      if (related.length && related.every(tentative)) return "unconfirmed_as_fact";
    }
  }
  return causalIssue(claims,disclosed) ? "unsupported_causality" : null;
}
