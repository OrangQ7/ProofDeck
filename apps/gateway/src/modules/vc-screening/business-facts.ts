/** Business meaning adjacent to a cited quantity. No guessed totals, annualisation
 * or conversion between stages. Unknown labels leave the other checks intact. */
import {financialPhrasing,reportedLoss} from "./financial-phrasing.js";
import {projected,tentative} from "./analyst-semantics.js";

export const BUSINESS_FACT_VERSION="operating-scope-2";
type Role =
  "contract"|"collection"|"trial"|"paid"|"pipeline"|"order"|"shipment"|
  "mrr"|"arr"|"newArr"|"intent"|"funded"|"gmv"|"revenue"|"profit"|
  "concentration"|"retention"|"customers"|"facility"|"cash"|"credit"|
  "registered"|"monthlyActive"|"dailyActive"|"fcf"|"invoiced";
type Stage="reported"|"planned"|"denied"|"unknown";
const magnitudes:Record<string,number>={k:1e3,thousand:1e3,"千":1e3,"万":1e4,m:1e6,million:1e6,"百万":1e6,"亿":1e8,b:1e9,billion:1e9,"十亿":1e9};
function currencyOf(before:string,after:string) {
  const tag=(before.match(/(RMB|CNY|USD|GBP|EUR|人民币|美元|英镑|欧元|[$£¥€])\s*$/i)?.[1]??
    after.match(/^\s*(RMB|CNY|USD|GBP|EUR|人民币|美元|英镑|欧元|元)/i)?.[1])?.toUpperCase();
  if(!tag)return undefined;
  if(["RMB","CNY","人民币","元","¥"].includes(tag))return "CNY";
  if(["美元","$"].includes(tag))return "USD";
  if(["欧元","€"].includes(tag))return "EUR";
  return ["英镑","£"].includes(tag)?"GBP":tag;
}
type Basis="prior"|"current"|"future";
export type OperatingFact={amount:string;scale?:number;currency?:string;role:Role;stage:Stage;period?:Basis;negative:boolean;rate:boolean};
const normalize=(s:string)=>s.normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g,"$1")
  .replace(/\b(free cash flow|revenues?|ARR|MRR)\d{1,2}(?=\s+(?:was|is|of|were|reached)\b)/gi,"$1")
  .replace(/[‐‑‒–−]/g,"-").replace(/\s+/g," ").trim();
const patterns:[Role,RegExp][]=[
  ["newArr",/(?:净?新增|新签|增量)\s*(?:ARR|年[度化]?经常性收入)|\b(?:net[- ]new|incremental|new)\s+(?:ARR|annual recurring revenue)\b/i],
  ["mrr",/\bMRR\b|\bmonthly recurring (?:basis|(?:subscription )?revenues?)\b|月(?:度)?(?:订阅|经常性| recurring )收入/i],
  ["arr",/\bARR\b|\bannual(?:ized|ised)? recurring (?:basis|(?:subscription )?revenues?)\b|年[化度]?(?:订阅|经常性)收入/i],
  ["concentration",/(?:客户|买家)(?:合计)?(?:占|贡献|集中度)|(?:前[十几一二三四五六七八九\d]+[大家名个]*|最大|头部)(?:客户|买家)|\b(?:customer concentration|(?:biggest|largest|top|single|leading)\s+(?:\d+\s+)?(?:customers?|clients?|accounts?|buyers?))\b/i],
  ["retention",/\b(?:NRR|NDR|(?:net |gross |dollar[- ]based |revenue |customer )+retention(?: rate)?)\b|留存率|续约率/i],
  ["trial",/\b(?:trial(?:ling|s)?|pilots?|free[- ]tier|free accounts?|unpaid (?:users?|accounts?)|proof of concept|POC)\b|试(?:用|点|运营)|免费(?:用户|客户|账户|账号)|未付费(?:用户|客户|账户|账号)/i],
  ["paid",/\b(?:paying|paid)\s+(?:(?:active|enterprise|business|monthly|annual)\s+)?(?:plans?|accounts?|customers?|subscribers?|members?|subscriptions?|users?|seats?|clients?|logos?)\b|\b(?:customers?|clients?|users?|accounts?) (?:have |are |on )?(?:paid|paying)\b|付费(?:订阅|账户|客户|用户|会员|账号|企业|席位|商户)|(?:账户|客户|企业|用户|账号|商户)(?:均|已|都|转为|开始|正式|经|完成){0,4}付费/i],
  ["registered",/\b(?:registered (?:users?|members?|accounts?)|registrations?|sign[- ]?ups?)\b|注册(?:总|的|累计)?(?:人数|数|用户|会员|账户|账号)/i],
  ["monthlyActive",/\b(?:MAUs?|monthly active (?:users?|accounts?))\b|月(?:度)?活(?:跃)?(?:用户|人数|账户|数)?/i],
  ["dailyActive",/\b(?:DAUs?|daily active (?:users?|accounts?))\b|日活(?:跃)?(?:用户|人数|账户|数)?/i],
  ["customers",/\b(?:customer|subscriber|user|client)(?:s| count| base| numbers?)\b|(?:订阅)?(?:客户|用户|订阅者)(?:总数|数量|数|规模)/i],
  ["facility",/\b(?:undrawn|unused|unutili[sz]ed|untapped|available)\b.{0,24}\b(?:credit|facility|facilities|revolver|lines?)\b|(?:尚?未(?:动用|使用|提取|提款|支用)|可用).{0,10}(?:授信|额度|信贷)/i],
  ["credit",/\b(?:credit (?:line|facility|limit)|line of credit|revolving facility)\b|授信(?:额度)?|信贷额度|信用额度/i],
  ["intent",/\b(?:LOIs?|MOU|non[- ]?binding|term sheets?|letters? of intent|(?:intends?|plans?|proposes?) to invest|proposed investment|indicative offer)\b|意向(?:投资|协议|出资|书|融资)|(?:投资|融资|出资)意向|拟(?:投资|出资)|投资条款清单|未交割/i],
  ["funded",/\b(?:raised|funds? (?:received|wired|raised)|proceeds (?:received|from)|(?:investors?|fund)\s+(?:has |have )?(?:wired|transferred|invested)|investment (?:received|proceeds)|funding (?:received|closed))\b|投资款|融资款|出资款|(?:融资资金|投资资金|资金)\s*(?:已|经|实际|全额|全部){0,4}(?:到位|到账|入账|打款)|(?:收到|获得).{0,10}(?:投资|融资)|(?:到账|到位)(?:的)?(?:融资|投资|资金)|(?:完成|筹集)(?:了)?(?:本轮)?融资/i],
  ["collection",/\b(?:cash (?:received|receipts?|collected|collections?|inflows?)|payments? (?:received|collected)|(?:received|collected) (?:cash|payments?|funds?)|remitted|collected|received)\b|回款|已收(?:款|现金)|(?:收到|实收|收回)(?:客户)?(?:货款|现金|款项|账款|付款)|实际收款|到账/i],
  ["cash",/\bcash (?:on hand|balance|held|available|in (?:the )?bank)\b|\b(?:holds?|held|has) (?:available )?cash\b|持有现金|现金余额|账面现金|可用现金|在手现金/i],
  ["pipeline",/\b(?:pipeline|sales funnel|prospects?|sales opportunit(?:y|ies)|prospective deals?|unsigned orders?)\b|(?:销售)?(?:管线|漏斗|商机|销售机会)|在谈(?:项目|订单|合同)?|洽谈中|意向订单|潜在订单/i],
  ["order",/\b(?:purchase orders?|orders? (?:received|signed|booked)|(?:signed|confirmed|binding|firm|booked) orders?|order (?:volume|count|value|book)|POs)\b|订单(?:总额|量|金额|数|额|规模)|(?:已签|签署|确认|获得|在手|签订)(?:的)?(?:采购)?订单|采购单|订货量/i],
  ["shipment",/\b(?:shipments?|shipped|deliveries|units delivered)\b|出货|发货|交付量/i],
  ["contract",/\b(?:bookings|TCV|contracts?|agreements?|contracted value)\b|合同(?:金额|额|价值|总价|总值|总额)?|签约(?:额|金额|总额)|已签约/i],
  ["invoiced",/\b(?:invoiced|billed|billings|invoices?)\b|开票|已开发票/i],
  ["gmv",/\b(?:GMV|gross merchandise (?:value|volume)|transaction volume)\b|(?:商品|平台|撮合)?(?:交易|成交)(?:总额|额|规模)/i],
  ["fcf",/\b(?:FCF|free cash flow)\b|自由现金流/i],
  ["profit",/\b(?:net (?:income|profit|loss)|profits?|earnings)\b|(?:净|营业|经营)?利润(?!率)|盈利额|净亏损/i],
  ["revenue",/\b(?:revenues?|turnover|sales)\b|(?:营业)?收入|营收|销售额/i],
];
const denied=/未(?:能|曾|有)?(?:收|到账|到位|付费|支付|签署|签订|交割|实现|转化)|尚无|没有(?:收到|签约|支付)|\b(?:never|did not|has not|have not|not yet|no (?:cash|payment|orders?|funds?|customers?))\b/i;
const prior=/前一轮|上(?:一)?轮|此前(?:一轮)?|上次融资|过往融资|\b(?:prior|previous|last|earlier)\b.{0,22}\b(?:round|raise|funding|financing)\b/i;
const current=/本轮|这轮|当前轮|此次融资|\b(?:this|current|ongoing|present)\b.{0,16}\b(?:round|financing|raise|funding)\b/i;
const future=/下(?:一)?轮|下一次融资|\b(?:next|upcoming|future)\b.{0,16}\b(?:round|financing|raise|funding)\b/i;
const period=(s:string):Basis|undefined=>prior.test(s)?"prior":current.test(s)?"current":future.test(s)?"future":undefined;
const growth=/增速|同比|环比|增长|上升|下降|增幅|降幅|\b(?:growth|grew|increased|declined|yoy|year.over.year|up|down)\b/i;
const quantity=/(\d+(?:\.\d+)?)\s*(%|(?:thousand|million|billion|[kmb])\b|百万|十亿|千|万|亿)?/gi;
const keywords=new Map(patterns);
function roleOf(s:string,isPct:boolean):Role|undefined{
  if(!isPct&&keywords.get("intent")!.test(s))return "intent";
  if(!isPct&&period(s)&&/融资|募资|筹集|\b(?:round|financing|funding|raise)\b/i.test(s))return "funded";
  if(!isPct&&/\b(?:from (?:the |an? )?(?:fund|investor)|in (?:funding|investment))\b/i.test(s)&&/\breceived\b/i.test(s))return "funded";
  if(!isPct&&keywords.get("order")!.test(s)&&!/unsigned|prospect|pipeline|意向|在谈|潜在/i.test(s)&&!keywords.get("shipment")!.test(s))return "order";
  return patterns.find(([,p])=>p.test(s))?.[0];
}
// Keep the words adjacent to this occurrence. A different number, sentence or
// coordinated clause starts a new context. Preserve a growth subject across a
// single comma only when the change itself carries no new metric.
export function operatingFacts(text:string):OperatingFact[]{
  const facts:OperatingFact[]=[];
  for(const sentence of financialPhrasing(normalize(text)).split(/[。;!\n]|(?<=\?)|\.\s+|\b(?:but|whereas|while)\b|但(?:是)?|然而/i)){
    let previous:Role|undefined;
    let previousPart="";
    for(const part of sentence.split(/,|\band\b|以及|另有|并且|同时|其中/i)){
      const matches=[...part.matchAll(quantity)];
      for(const [i,m] of matches.entries()){
        const a=m.index!,b=a+m[0].length;
        const left=part.slice(Math.max(0,a-95),a),right=part.slice(b,Math.min(matches[i+1]?.index??Infinity,b+68));
        if(!m[2]&&(/^\s*(?:年|月|日|季度|财季)/.test(right)||/(?:\bQ|第|\bFY)\s*$/i.test(left)||
          /^(?:19|20)\d{2}$/.test(m[1]!)&&/(?:^|in |year |as of |年度?)$/i.test(left.trimStart())))continue;
        const isPct=m[2]==="%";
        const priorAmount=matches[i-1];
        const before=priorAmount?part.slice(priorAmount.index!+priorAmount[0].length,a):left;
        const context=(before+" "+right).trim();
        let role=roleOf(context,isPct);
        if(isPct&&/(?:\btop\s+\d+\s+(?:customers?|clients?)|前\s*\d+\s*大?客户)/i.test(left))role="concentration";
        if(!role&&previous&&(isPct&&growth.test(context)||/^\s*(?:达到?|为|at\b|of\b)/i.test(before)))role=previous;
        if(!role&&priorAmount&&(!priorAmount[2]||/^(?:19|20)\d\d$/.test(priorAmount[1]!)))role=roleOf(left,isPct);
        if(!role)continue;
        previous=role;
        const stage=tentative(context.replace(/\b(?:in|by|during|as of|through) May\b/g,""))?"unknown":denied.test(context.split(/\b(?:excluding|except|excluding the)\b|剔除|不含/i)[0]!)?"denied":
          projected(context)||role==="intent"?"planned":"reported";
        const negative=reportedLoss(before)||/(?:negative|负数?|亏损|净流出|[-(])\s*(?:RMB|CNY|GBP|USD|EUR|[$£¥€]|人民币|美元)?\s*$/i.test(before)||
          /(?:为负|负值|negative)\s*[,，]\s*(?:达(?:到)?|为|at|of)?\s*(?:人民币|美元|RMB|USD|\$)?\s*$/i.test(previousPart+","+before);
        facts.push({amount:String(Number(m[1]))+(isPct?"%":""),role,stage,period:period(left),negative,
          currency:isPct?undefined:currencyOf(before,right),scale:magnitudes[m[2]?.toLowerCase()??""],rate:isPct&&growth.test(context)});
      }
      if(!matches.length)previous=roleOf(part,false);
      previousPart=part.slice(-45);
    }
  }
  return facts;
}

// Only compare explicit, like-for-like endpoints. A growth rate can slow
// while revenue increases, so use the direction governing this pair.
function reversed(text:string){
  for(const clause of normalize(text).split(/[。;!?]|\.\s+/)){
    if(tentative(clause))continue;
    const pair=/(?:from\b|从|由)\s*([$¥£€]|USD|RMB|GBP|EUR|人民币)?\s*(-?\d+(?:\.\d+)?)\s*(%|million|billion|thousand|[万亿千])?\s*(to\b|(?:上升|增长|增|升|提高|减少|降低|下降|降|下滑|下跌|跌)?(?:至|到))\s*([$¥£€]|USD|RMB|GBP|EUR|人民币)?\s*(-?\d+(?:\.\d+)?)\s*(%|million|billion|thousand|[万亿千])?/gi;
    for(const m of clause.matchAll(pair)){
      if(m[1]&&m[5]&&m[1]!==m[5]||m[3]?.toLowerCase()!==m[7]?.toLowerCase())continue;
      const direction=m[4]!.toLowerCase()==="to"?clause.slice(0,m.index).trim().split(/\s+/).pop()??"":m[4]!;
      const delta=Number(m[6])-Number(m[2]);
      if(delta<0&&/^(?:上升|增长|增|升|提高|accelerated|increased|rose|grew|climbed|jumped)/i.test(direction)||
         delta>0&&/^(?:减少|降低|下降|降|下滑|下跌|跌|slowed|declined|decreased|fell|dropped|decelerated)/i.test(direction))return true;
    }
  }
  return false;
}

function compatible(a:Role,b:Role){
  if(a===b)return true;
  if(a==="credit"&&b==="facility")return true;
  if(a==="customers"&&b==="paid")return true;
  return false;
}

// A completed event needs separate support even when a model drops the amount.
// A question or a denial is not an assertion that the conversion happened.
const transitions:[Role,Role,RegExp][]=[
  ["trial","paid",/转为付费|转成付费|已经?付费|转付费成功|\b(?:converted to (?:a )?paid|now paying|paying customers?|paid subscribers?)\b/i],
  ["pipeline","order",/已(?:经)?(?:获[得取]|签[下订署]?|收到|确认)(?:了)?(?:正式|采购)?订单|\b(?:received|signed|confirmed|booked) (?:the |a )?(?:purchase )?orders?\b/i],
  ["contract","collection",/已(?:经)?(?:全额)?(?:回款|收款|收到货款|收到现金)|\b(?:cash (?:has been |was )?(?:received|collected)|received payment|collected cash)\b/i],
  ["intent","funded",/(?:融资款|投资款|资金)已(?:经)?(?:到账|到位)|本轮已交割|\b(?:round (?:has )?closed|funds (?:have been |were )?received|investment (?:was )?wired)\b/i]
];
export function transitionIssue(text:string,contexts:readonly string[]):string|null{
  for(const c of normalize(text).split(/[。;,!]|(?<=\?)|\.\s+|\bbut\b|但(?:是)?/i)){
    if(/^\s*(?:(?:please )?(?:check|request|obtain|review)\b|请?(?:索取|提供|核对|查阅))/i.test(c))continue;
    if(/\d/.test(c)||tentative(c)||projected(c)||denied.test(c)||/不等于|不意味|未转|并非|\bnot\b/i.test(c))continue;
    for(const [from,to,claim] of transitions){
      if(!claim.test(c))continue;
      const related=contexts.flatMap(s=>normalize(s).split(/[。;,!?]|\.\s+|\bbut\b|但(?:是)?/i));
      if(related.some(s=>keywords.get(from)!.test(s))&&!related.some(s=>!denied.test(s)&&!tentative(s)&&!projected(s)&&
        (claim.test(s)||keywords.get(to)!.test(s))&&!/\bnone\b|尚未|未转|未交割|\bnon[- ]?binding\b|不具约束力/i.test(s)))return "unconfirmed_as_fact";
    }
  }
  return null;
}

export function businessIssue(text:string,contexts:readonly string[],requireOperatingSource=false):string|null{
  const transition=transitionIssue(text,contexts);
  if(transition)return transition;
  if(reversed(text))return "amount_mismatch";
  const asserted=operatingFacts(text);
  if(!asserted.length)return null;
  const support=contexts.flatMap(operatingFacts);
  for(const a of asserted){
    if(a.stage==="unknown")continue;
    const amounts=support.filter(b=>a.amount===b.amount);
    if(!amounts.length){
      if(requireOperatingSource&&["paid","funded","collection","order","arr","mrr","newArr"].includes(a.role)&&a.stage==="reported")return "unconfirmed_as_fact";
      continue;
    }
    const roles=amounts.filter(b=>compatible(a.role,b.role));
    if(!roles.length)return "metric_mismatch";
    const periods=roles.filter(b=>!a.period||!b.period||a.period===b.period);
    if(!periods.length)return "period_mismatch";
    // All dimensions must be supported by the same occurrence. Two separate
    // quotations may contain identical digits under different units or stages.
    const signs=periods.filter(b=>a.negative===b.negative&&
      (!a.currency||!b.currency||a.currency===b.currency)&&(!a.scale||!b.scale||a.scale===b.scale));
    if(!signs.length)return "amount_mismatch";
    if(a.stage==="reported" && signs.every(b=>b.stage!=="reported"))
      return signs.some(b=>b.stage==="planned")?"forecast_as_actual":"unconfirmed_as_fact";
    if(a.stage==="denied"&&signs.every(b=>b.stage==="reported"))return "unconfirmed_as_fact";
  }
  return null;
}
