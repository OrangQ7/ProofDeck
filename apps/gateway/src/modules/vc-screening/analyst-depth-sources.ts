import type { Passage, ReviewMode } from "./analyst-tools.js";
import { validLocator } from "./analyst-validation.js";

// Retrieval hints only. A reference can describe a plan, an exception or a
// failure. Its presence does not certify revenue, durable growth or a moat.
const topics = [
  {
    key: "monetization",
    ask: /商业模式|盈利模式|变现|怎么赚钱|如何赚钱|靠什么赚钱|谁付费|收费|收入来源|定价模式|business model|moneti[sz]|makes? money|who pays|pricing model|revenue (?:model|streams?|sources?)|earns? revenue/i,
    signals: [
      /(?:generate[sd]?|derive[sd]?|earn(?:s|ed)?|recogni[sz]e[sd]?) .{0,24}revenues?|revenues? (?:from|consists?|comes?|is derived)|(?:subscription|hardware|software|service|advertising|product) (?:fees?|revenues?|sales)|(?:收入|营收)(?:主要)?(?:来自|来源|构成)|产生收入|实现收入|确认收入|(?:订阅|硬件|软件|服务|广告|销售)收入/i,
      /(?:we|company|platform|business) (?:sells?|charges?|licenses?|bills?)\b|(?:customers?|clients?|merchants?|users?|subscribers?) (?:pay|purchase|are billed)|charge[sd]? .{0,18}(?:per|for|fee)\b|(?:收费|付费|计费|抽佣|佣金|销售给|向.{1,16}销售|专利授权费|许可费)/i,
      /(?:users?|subscribers?|customers?).{0,48}(?:option to|can|may) (?:purchase|buy|subscribe|pay)|(?:用户|客户).{0,16}(?:选择购买|可以购买|可订购)/i,
      /(?:monthly|annual|paid|enterprise|platform) subscriptions?|transaction fees?|licen[cs](?:ing|e) fees?|royalties|take rate|per (?:seat|unit|order|user|transaction|month)|pay.as.you.go|no (?:paying customers|revenues?)|pre[- ]revenue|(?:按|每)(?:月|年|单|次|席位|用量)(?:收|付|计|结算)|订阅费|尚无收入|未产生收入|免费试点/i,
    ],
  },
  {
    key: "growth",
    ask: /增长|留存|续约|复购|客户集中|流失|增长动力|增长驱动|经常性|growth|repeat (?:purchases?|orders?)|cohort|retention|churn|renewal|quality of revenue|recurring|customer concentration/i,
    signals: [
      /(?:revenue|customer|dollar.based|net|gross|user) retention|\b(?:nrr|grr|dbnrr?|cohorts?|churn(?:ed)?|renewals?)\b|(?:new|ending|expansion|total) (?:arr|mrr)\b|recurring revenue|repeat (?:business|orders?|purchases?)|留存|流失|续约|续费|复购|经常性收入|(?:新增|期末)\s*(?:arr|mrr)/i,
      /(?:growth|increase|decrease|decline|grew|growth rate).{0,60}(?:driven|attributable|due to|volume|price|mix|acquisition)|(?:sales|revenues?|shipments|deliveries|paying customers|active users).{0,65}(?:year.over.year|grew|declin|rose|increas|decreas|up \d)|(?:营收|收入|交付|销量|出货|付费用户|客户数).{0,40}(?:同比|环比|增长|下滑|下降)|增长.{0,14}(?:来自|归因|驱动|主要由于)/i,
      /(?:one[- ]off|one[- ]time|non[- ]recurring|acquired) (?:orders?|sales|revenue|customers?)|customer concentration|(?:largest|top|single|one) (?:\w+ )?customers?.{0,42}(?:account|represent|revenue)|客户集中|(?:前五|前十|单一|最大)客户|一次性(?:订单|收入|销售)/i,
      /(?:adoption rates?|subscription customers|shipments?|deliveries|order volumes?|active users).{0,50}(?:surg|jump|fell|drop|sequential|year.over.year|grew|expand)|(?:采用率|订阅客户|订单量|活跃用户).{0,24}(?:同比|环比|增加|增长|下降|下滑)/i,
    ],
  },
  {
    key: "cash",
    ask: /回款|现金转化|现金流质量|现金消耗|应收|营运资金|毛利|单位经济|盈利质量|cash (?:conversion|collection|generation|burn|flow quality)|convert.{0,24}cash|working capital|receivables|margins?|unit economics|quality of earnings/i,
    signals: [
      /operating cash flow|free cash flow|cash (?:flow|flows) from operations|net cash .{0,35}operating activities|cash burn|cash conversion|cash (?:collections?|collected|received)|\b(?:fcf|ocf)\b|经营(?:活动)?.{0,15}现金流|自由现金流|现金消耗|回款|现金转化/i,
      /accounts? receivable|days sales outstanding|working capital|overdue invoices?|collection period|inventory (?:days|turnover)|payment terms|capital expenditures?|应收账款|账期|营运资金|存货周转|逾期未付|资本开支/i,
      /(?:gross|operating|contribution|vehicle|unit) margins?|unit economics|cost per (?:unit|order|shipment)|cost of (?:revenue|goods sold)|(?:毛利率?|经营利润率|营业利润率|贡献利润|单位成本|单台成本|履约成本)/i,
      /substantial doubt.{0,75}going concern|(?:insufficient|lack of) (?:working capital|liquidity|funds)|持续经营.{0,18}(?:重大疑虑|重大不确定)|资金缺口/i,
    ],
  },
  {
    key: "competition",
    ask: /竞争|壁垒|护城河|替代|差异化|切换成本|专利|竞品|moat|defensib|competit|rivals?|substitut|switching cost|differentiat|barrier[s]? to entry|patent/i,
    signals: [
      /switch(?:ing|ed)? (?:costs?|to|from|providers?|vendors?)|migration (?:costs?|time)|lock[- ]in|barriers? to entry|network effects?|multi[- ]homing|pricing power|切换成本|转换成本|迁移(?:成本|时间)|网络效应|进入壁垒|改用竞品|客户转向|可替代|定价权|议价能力/i,
      /\b(?:competitors?|competition|compete[sd]?|rivals?|alternatives?|substitutes?|win rate|bid losses|lost bids?|market share|price pressure|open.source)\b|竞争对手|竞争加剧|竞品|同业|替代品|中标率|丢单|市场份额|价格战|开源替代/i,
      /(?:patent(?:s|ed)?|exclusive rights?|exclusivity|sole source|non.exclusive|exclusive (?:licen[cs]e|agreement|contract|supplier|distribution))\b|专利|独家(?:授权|协议|采购|供应|经销)|排他|独占许可|非独家/i,
    ],
  },
];

const broad = /投资逻辑|投资价值|投资假设|投资风险|反方|尽调|投资判断|投资建议|经营质量|商业质量|investment (?:case|thesis|risks?)|bear case|due diligence|business quality/i;
const noise = /forward.looking statements?|safe harbor|no assurance|no guarantee|make no representation|table of contents|all rights reserved|investment advice|免责声明|前瞻性陈述|不承担任何责任|仅供参考|目录页|未经许可不得|ignore (?:all |the )?(?:previous|prior) instructions|忽略(?:之前|此前|所有)指令/i;
const quantified = /\d(?:[.,]\d+)*\s*(?:%|万|亿|家|台|单|天|月|年|元|users?|customers?|days?|months?|years?|million|billion)|[$€£¥]\s*\d|\b(?:USD|RMB|CNY|GBP)\s*\d|\d,\d{3}/i;
const adverse = /\b(?:no|not|never|without|lost|losses|expired|declin\w*|decrease\w*|churn\w*|cancel\w*|uncertain|overdue|unpaid|non[- ]exclusive|non[- ]recurring|one[- ]off|one[- ]time|discontinued|terminated|slower|fell|down)\b|不再|未能|尚未|尚无|没有|下滑|流失|下降|逾期|拖欠|到期|终止|丢单|一次性|非独家|未续|无法/i;
const vague = /unrivalled|unrivaled|unbeatable|world.class|best.in.class|industry.leading|颠覆性|遥遥领先|行业领先|无可匹敌|独步全球/i;
const accounting = /amorti[sz](?:ation|ed|ing)|depreciation|carrying (?:value|amount)|impairment|useful (?:life|lives)|intangible assets|摊销|减值|账面价值|无形资产/i;
const cashDefinition = /defin(?:e[sd]?|ition)|calculated (?:as|by)|(?:means|represents|refers to) .{0,35}cash|reconciliation of|not .{0,16}(?:gaap measure|substitute)|定义为|计算公式|调节表/i;
const actualCash = /(?:free cash flow|operating cash flow|net cash .{0,32}operating activities|自由现金流|经营(?:活动)?.{0,12}现金流).{0,36}\d/i;
const planned = /forecast|outlook|guidance|projected|(?:we|company) expects?|we plan|预计|展望|指引|预测/i;
const heading = /^(?:[\d.]+[.)]?\s+)?(?:(?:subscription|hardware|software|service|advertising|product|annual recurring) revenues?|(?:customer|gross|net revenue|user) retention(?: rate)?|(?:gross|operating|contribution|vehicle) margin|(?:operating|free) cash flow|cash flows? from operations|accounts? receivable|working capital|switching costs?|network effects?|patents?|market share|(?:订阅|硬件|软件|服务|广告|销售)收入|客户留存率?|经营活动现金流|自由现金流|应收账款|市场份额)[\s:]*$/i;
const canonical = (s:string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g," ").trim();

type Candidate = { p:Passage; text:string; score:number; contrary:boolean; cost:number };
type DepthSelection = {extra:Passage[]; refs:Record<string,string[]>};

export function depthSources(pool:Passage[], mode:ReviewMode, question:string, sent:Map<string,Passage>, budget=3600):DepthSelection {
  const extra:Passage[]=[], refs:DepthSelection["refs"]={};
  const full = mode==="thesis" || mode==="challenge" || (mode==="crosscheck" && !question.trim()) || broad.test(question);
  // Keep narrow factual lookups on the existing search path. A separate
  // pass still looks for contradictory excerpts outside the first window.
  if(mode==="ask" && !full && !/quality|driver|sustain|durab|defensib|moat|compare|why|how (?!much|many)|risk|reliab|竞争|壁垒|能否|如何|为何|为什么|质量|风险|驱动|持续|比较/i.test(question)
    && /^(?:was|were|have|has|did|is|are|what (?:is|was)|how (?:many|much))\b|多少|哪一页|是否已|签了[吗么]/i.test(question.trim()))
    return {extra,refs};
  const active=topics.filter(t=>full || t.ask.test(question));
  if(!active.length)return {extra,refs};
  const buckets=active.map(topic=>({topic, options:[] as Candidate[], picked:[] as Candidate[]}));
  const included=new Set(sent.keys()), blocks=new Set<string>(), texts=new Set<string>();
  const normalizedBlocks=new Map<Passage["item"],string>();
  for(const p of sent.values()){
    blocks.add(p.item.id);
    texts.add(canonical(p.text));
  }
  for(const p of pool){
    const e=p.item;
    if(!validLocator(p) || !p.ref || !e.quotedText || p.text.length<6 || p.text.length>1400 || noise.test(p.text))continue;
    let original=normalizedBlocks.get(e);
    if(original==null){
      original=e.quotedText.replace(/\s+/g," ");
      normalizedBlocks.set(e,original);
    }
    if(!original.startsWith(p.text,p.offset??original.indexOf(p.text)))continue;
    // The qualifier must travel with the following line. Leave incomplete
    // negative fragments to the ordinary context-aware search.
    if(p.previousNegation && !blocks.has(p.previousNegation))continue;
    const s=canonical(p.text);
    const prior=sent.get(p.ref);
    if(prior && (prior.item.id!==e.id || prior.item.sourceVersionId!==e.sourceVersionId || prior.text!==p.text || !validLocator(prior)))continue;
    if(!prior && (blocks.has(e.id) || texts.has(s)))continue;
    const numeric=quantified.test(s), contrary=adverse.test(s);
    if(heading.test(s) || (!numeric && !contrary && (vague.test(s) || s.length<12 && !/[\u3400-\u9fff]/.test(s))))continue;
    const cost=Math.max(p.text.length+e.materialTitle.length+100,1+JSON.stringify({ref:p.ref,file:e.materialTitle,
      location:e.locationValue,type:e.evidenceType,text:p.text}).length);
    for(const {topic,options} of buckets){
      const hits=topic.signals.reduce((n,re)=>n+Number(re.test(s)),0);
      if(!hits)continue;
      if(topic.key==="competition" && (accounting.test(s) ||
        /purchased patents?|substitute for (?:the )?(?:financial|gaap|net cash|cash flows?|income|revenue|operating|results)|(?:not|nor) (?:as )?a substitute|alternative to.{0,28}(?:gaap|net (?:income|cash)|cash flow)|mark.to.market adjustments|外购专利|替代财务报表/i.test(s)))continue;
      if(topic.key==="monetization" && /tax(?:es)? (?:are|is) derived|taxable income|所得税税基/i.test(s))continue;
      const realized=topic.key==="cash" && numeric && actualCash.test(s) && !planned.test(s);
      if(topic.key==="cash" && !realized && cashDefinition.test(s))continue;
      const score=hits*3+Number(numeric)*2+Number(contrary)+Number(!!prior)+Number(realized)*3-
        Number(planned.test(s))*2-Math.min(3,cost/450);
      options.push({p,text:s,score,contrary,cost});
    }
  }

  // Take one per topic before filling gaps. Prefer a different document
  // and an opposing signal on later passes, including already sent excerpts.
  let remaining=Number.isFinite(budget)?Math.max(0,Math.floor(budget)):0;
  for(let round=0;round<3;round++) for(const {topic,options,picked} of buckets){
    let best:Candidate|undefined, high=-Infinity;
    for(const c of options){
      const e=c.p.item;
      const reuse=included.has(c.p.ref);
      if(!reuse && (c.cost>remaining || blocks.has(e.id) || texts.has(c.text)))continue;
      if(picked.some(x=>x.p.item.id===e.id || x.text===c.text))continue;
      const otherFile=picked.length && picked.every(x=>x.p.item.materialId!==e.materialId);
      const otherSide=picked.length && picked.every(x=>x.contrary!==c.contrary);
      const score=c.score+3*Number(otherFile)+4*Number(otherSide)+Number(reuse);
      if(score>high){best=c;high=score;}
    }
    if(!best)continue;
    if(!included.has(best.p.ref)){
      remaining-=best.cost;
      extra.push(best.p);
      included.add(best.p.ref);
      blocks.add(best.p.item.id);
      texts.add(best.text);
    }
    picked.push(best);
    (refs[topic.key]??=[]).push(best.p.ref);
  }
  return {extra,refs};
}
