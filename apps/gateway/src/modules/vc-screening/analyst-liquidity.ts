// Bind a cash horizon to its funding condition. A matching numeral (for
// example, a customer count or a lease term) is not evidence of runway.
const horizon = /\brunway\b|(?:资金|现金).{0,18}(?:足够|不足|足以|支撑|维持|覆盖|保障|支持|撑|够用|跑道|续航|可用)|(?:融资后|资金到账后).{0,16}(?:可运营|可经营|运转)|\b(?:cash|funds?|capital|liquidity|resources?)\b.{0,55}\b(?:enough|sufficient|insufficient|funds?|finances?|lasts?|covers?|supports?|sustains?)\b|\b(?:months? of cash|cash for|funded for|fund (?:our |its |the )?(?:current )?operations|sufficient (?:cash|funds|liquidity|capital))\b/i;
export const liquiditySignal = /\b(?:runway|going[- ]concern|insufficient (?:cash|liquidity|working capital|funds)|lack of (?:working capital|liquidity|funds))\b|持续经营.{0,18}(?:重大|不确定)|资金缺口|(?:现金|资金).{0,12}(?:维持|支撑|撑|足以|覆盖|跑道).{0,8}个月/i;
const period = /(\d+(?:\.\d+)?)\s*[-‐‑–]?\s*(months?\b|years?\b|weeks?\b|days?\b|个月|月(?!\d)|年(?!度)|周|天)/gi;
const funding = /\b(?:if|upon|assuming|provided|subject to|conditional on|after|once|with|following|including|depends? on|requires?|only with|from|using)\b.{0,52}\b(?:funding|financing|financed|investment|proceeds|offer(?:ing)?|round|raise|capital injection|bridge loan|loan proceeds|fundrais(?:e|ing)|closing|(?:fresh|new|more|additional) capital|capital raise)\b|\bpost[- ](?:raise|funding|financing|money|closing|round)\b|\b(?:funding|financing|offering|round|raise|proceeds) (?:would |will |could )?(?:extend|give|provide|add)s?\b|(?:若|如|假设|依赖|取决于|需|计入|收到|完成).{0,16}(?:融资|募资|募集资金|本轮|资金到账|投资款|过桥贷款)|(?:融资|募资|募集资金|本轮|投资款|资金).{0,10}(?:后|成功|到账|到位|交割|完成)/i;
const negative = /\b(?:insufficient|inadequate|not (?:enough|sufficient|have|last|cover|fund|expect|be sufficient|be enough)|cannot|can't|short of|less than|under(?=\s+\d)|unable to)\b|不足|不够|不及|无法|不能|少于|不到|短于|低于/i;
// Reference to historical closing receipts does not by itself make existing funds conditional.
const settled = /\b(?:round|financing|offering) (?:has |had )?closed\b|\b(?:proceeds (?:already )?received|funds (?:were |are |have been )?(?:already )?received|cash in (?:the )?bank from the completed)\b|(?:融资款|募集资金|资金|投资款)已(?:经)?(?:到账|到位)|本轮已交割/i;
const dependsOnFunding=(s:string)=>funding.test(s) && (!settled.test(s)||/\b(?:if|provided|assuming|subject to|conditional on|would|pending)\b|若|如|假设|仍需|尚未/i.test(s));
const question = /[?？]|是否|能否|尚待|待核实|无法确认|不能确认|未披露|\b(?:whether|unclear|unknown|not disclosed|cannot (?:verify|confirm|establish)|unverified|no evidence)\b/i;
const normalize = (s:string)=>s.normalize("NFKC").replace(/\s+/g," ").trim();
const sentences = (s:string)=>normalize(s).split(/[。;!]|\.\s+|(?<=\?)|\b(?:but|whereas)\b|但(?:是)?|然而/i);
const units = (s:string)=>/month|月/i.test(s)?"month":/year|年/i.test(s)?"year":/week|周/i.test(s)?"week":"day";
const historical = /\b(?:previously|last year|last quarter|previous (?:quarter|year)|as of (?:the )?(?:previous|last)|was .{0,32}in (?:19|20)\d\d)\b|此前|去年|上季度|上个季度|上年度/i;
const present = /\b(?:now|today|current(?:ly)?|at present)\b|当前|目前|现有|现阶段|如今/i;

// Context outside a clipped quote can restrict the claim, never contribute
// another duration. Recover e.g. "If the offering closes," before the quote.
function surrounding(context:string, original?:string) {
  if (!original || original===context) return context;
  const pos=original.indexOf(context);
  if (pos<0 || original.lastIndexOf(context)!==pos) return context;
  const left=sentences(original.slice(Math.max(0,pos-180),pos)).at(-1) ?? "";
  const right=sentences(original.slice(pos+context.length,pos+context.length+140))[0] ?? "";
  return [left,context,right].join(" ");
}

function durations(text:string) {
  return sentences(text).flatMap(sentence=>{
    if(!horizon.test(sentence))return [];
    const values=[...sentence.matchAll(period)].filter(m=>!(units(m[2]!)==="year" && /^(?:19|20)\d\d$/.test(m[1]!)));
    return values.flatMap((m,i)=>{
      const previous=values[i-1];
      const left=sentence.slice(previous ? previous.index!+previous[0].length : 0,m.index);
      const right=sentence.slice(m.index!+m[0].length,values[i+1]?.index);
      // A second duration can carry its own funding assumption, e.g.
      // "6 months of runway, or 18 months if we close the round."
      const split=/,|\bor\b|\band\b|或|以及/i;
      const before=i ? left.split(split).at(-1)! : left;
      const after=i+1<values.length ? right.split(split)[0]! : right;
      const clause=before+m[0]+after;
      if(!horizon.test(clause) && !(i && funding.test(clause)))return [];
      return [{value:Number(m[1]),unit:units(m[2]!),conditional:dependsOnFunding(clause),
        former:historical.test(clause),current:present.test(clause),
        short:negative.test(clause),question:question.test(clause)}];
    });
  });
}

const concern = /going[- ]concern|持续经营/i;
const clear = /\b(?:no|without|not any)\b.{0,32}(?:going[- ]concern|substantial doubt)|(?:doubt|risk|uncertainty|concerns?) (?:was |has been |is )?(?:resolved|removed|eliminated|alleviated)|(?:没有|不存在|并无|无重大|消除).{0,8}持续经营|持续经营.{0,16}(?:不存在|已消除|已解除|无重大|没有)/i;
const warning = /substantial doubt|material uncertainty|significant doubt|重大(?:疑虑|不确定|风险)|严重疑虑/i;

export function liquidityIssue(text:string, contexts:readonly string[], originals:readonly string[]=[]):string|null {
  if (!horizon.test(text) && !concern.test(text)) return null;
  const expanded=contexts.map((context,i)=>surrounding(context,originals[i]));
  if (concern.test(text)) {
    const stated=expanded.flatMap(sentences).filter(s=>concern.test(s)&&!question.test(s));
    for(const clause of sentences(text).filter(s=>concern.test(s)&&!question.test(s))) {
      if(clear.test(clause) && stated.some(s=>warning.test(s)&&!clear.test(s)) && !stated.some(s=>clear.test(s)))
        return "negation_mismatch";
    }
  }
  const support=expanded.flatMap((s,i)=>durations(s).filter(d=>!d.question &&
    [...normalize(contexts[i]!).matchAll(period)].some(m=>Number(m[1])===d.value && units(m[2]!)===d.unit)));
  for (const claim of durations(text)) {
    if (claim.question)continue;
    const matches=support.filter(s=>s.value===claim.value && s.unit===claim.unit);
    if (!matches.length)return "metric_mismatch";
    const aligned=matches.filter(s=>!(claim.current && s.former || claim.former && s.current));
    if (!aligned.length)return "period_mismatch";
    const same=aligned.filter(s=>s.short===claim.short);
    if (!same.length)return "negation_mismatch";
    if (!claim.conditional && same.every(s=>s.conditional))return "forecast_as_actual";
  }
  return null;
}
