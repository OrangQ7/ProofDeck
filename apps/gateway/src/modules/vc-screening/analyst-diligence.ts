import type { Passage, ReviewMode } from "./analyst-tools.js";
import { source, validLocator } from "./analyst-validation.js";
import { noncashQuestion } from "./analyst-noncash.js";
import { liquiditySignal } from "./analyst-liquidity.js";

type Topic = "monetization" | "growth" | "cash" | "competition";
type Pair = readonly [string, string];
type Test = { match:RegExp; topic:Topic; thesis:Pair; challenge:Pair };

// The match selects a question, never a factual assertion or a score.
// Both readings have to be falsifiable using records an investor could request.
const noRevenue=/尚无收入|未产生收入|未确认收入|尚未实现收入|收入(?:为|是)?\s*(?:零|0(?![.\d]))|\b(?:no (?:recognized )?revenues?|pre.revenue|zero revenues?)\b|[$¥£€]\s*0(?:\.0+)?\s+(?:in )?(?:total )?revenues?\b|\brevenue (?:was |of )?[$¥£€]\s*0(?![.\d])/i;
const multiStream=/hardware sales.{0,70}subscriptions?|subscriptions?.{0,60}hardware sales|硬件销售.{0,40}订阅|订阅.{0,40}硬件销售/i;
const tests: Test[] = [
  { topic:"cash",match:liquiditySignal,
    thesis:["剔除尚未到账的融资和受限资金，现有现金能撑到哪个里程碑？请逐月核对银行余额、工资、到期债务和已签付款承诺。",
      "Excluding restricted cash and unreceived funding, which milestone can the company reach? Match bank balances to monthly payroll, debt maturities and committed payments."],
    challenge:["若本轮延期，哪笔必付支出会最先造成资金缺口？对照银行流水、债务到期表和交割凭证，核实资金能否及时到账。",
      "If the round slips, which payment would first leave a cash shortfall? Check bank statements, debt maturities and closing receipts against that due date."] },
  { topic:"monetization",match:noRevenue,
    thesis:["这个报告期后是否有首笔付费？如有，请把订单、履约记录、收入确认日期和到账凭证逐笔对照。",
      "Was there a first paying customer after this reporting date? If so, reconcile the order, fulfilment, recognition date and payment receipt."],
    challenge:["若报告期后出现首笔付费，如何排除试用或一次性支持？请核对付款人与后续复购、退款记录。",
      "If a payment followed this reporting date, could it have been a one-off? Match the payer to later repeat orders and refunds."] },
  { topic:"monetization",match:multiStream,
    thesis:["按硬件、订阅及其他服务拆开合同价款、开票和实收。哪些收入来源已经单独收费，哪些只出现在产品组合里？",
      "Split contracts, invoices and receipts across hardware, subscriptions and other services. Which streams have separate paying customers?"],
    challenge:["排除硬件捆绑后，有客户单独为服务付款或续费吗？请核对分项报价、续约合同和到账记录。",
      "After excluding hardware bundles, do buyers pay for or renew services separately? Compare line-item pricing, renewals and receipts."] },
  { topic:"growth",match:/\b(?:net retention|net revenue retention|renewals?|churn|dollar.based net retention|expansion revenue|ARR|NRR)\b|净留存|续约|续费|年经常性收入|流失/i,
    thesis:["按到期批次核对续约合同和回款。剔除涨价、待续约和捆绑销售后，老客户用量或付费席位还在增长吗？",
      "Match renewal cohorts to receipts. After removing repricing, pending renewals and bundles, did paid seats or usage actually expand?"],
    challenge:["把流失客户也计入期初客群，剔除涨价和待续约金额。下个续约周期的付费留存与实收是否仍能维持？",
      "Keep lost accounts in the starting cohort. After removing price increases and pending renewals, do paid retention and receipts hold next cycle?"] },
  { topic:"monetization",match:/\b(?:marketplace|advertis\w*|take rate|gross merchandise|memberships?|in.app purchases?|freemium|gmv)\b|会员|广告|抽佣|交易额|平台佣金/i,
    thesis:["把付费用户或广告主的订单与结算单配对。扣除退款和渠道分成后，每批用户能带来多少实收？",
      "Match payer or advertiser orders to settlements. How much remains per cohort after refunds and platform fees?"],
    challenge:["若同批用户在补贴停止后仍重复付费，且结算净额覆盖获客成本，是否应重新评估变现风险？核对分批订单和分成明细。",
      "Check repeat orders and settlements after subsidies end. Would net proceeds above acquisition cost weaken the monetization objection?"] },
  { topic:"growth",match:/\b(?:shipments?|deliveries|delivered|vehicle margin|units sold|selling price|product mix|volume growth)\b|出货|交付量|单价|产品组合|销量|车型/i,
    thesis:["按产品拆开销量、净售价和单位成本。把退货和折扣计入后，同一产品的毛利额与回款是否跟上交付？",
      "Bridge units, net price and cost by product. After discounts and returns, did gross profit and receipts keep up with deliveries for the same products?"],
    challenge:["抽查下一批交付的签收单、返利和实收。若同款产品在折扣减少后仍能维持销量和单位毛利，是否削弱价格压力的解释？",
      "Match the next batch to acceptance records, rebates and receipts. Would stable volume and unit margin with smaller discounts weaken the pricing concern?"] },
  { topic:"monetization",match:/\b(?:subscriptions?|license fees?|per seat|saas|subscribers?|paid seats?|recurring revenue|module adoption|billing)\b|订阅|许可费|付费席位|按量计费|模块采用/i,
    thesis:["选同一客户的一份合同，把激活、开票和到账逐笔对上。新增模块或使用量里，哪些真正带来了额外付款？",
      "Trace one contract from activation to invoicing and payment. Which extra modules or usage generated incremental cash?"],
    challenge:["若新增用量能在不扩大折扣的情况下带来额外实收，是否应降低对捆绑赠送的担忧？请核对合同变更单和银行流水。",
      "Would paid expansion at renewal without deeper discounts weaken the bundling concern? Match amendments to bank receipts."] },
  { topic:"monetization",match:/\b(?:pilots?|trials?|backlog|purchase orders?|orders?|acceptance|design wins?|commercialization|milestone payments?)\b|试点|意向订单|在手订单|验收|量产|里程碑付款/i,
    thesis:["从签约项目中抽样，逐份核对取消条款、验收记录和付款日期。哪一步决定订单能否变成现金？",
      "Sample signed projects and trace cancellation rights, acceptance and payment dates. Which milestone determines whether orders turn into cash?"],
    challenge:["对比到期批次的取消、验收和回款记录。如果后续批次按期验收并付款，订单落空的担忧还成立吗？",
      "Compare cancellations, acceptance and collections by due cohort. Would the next cohort paying on time after acceptance counter the order risk?"] },
  { topic:"cash",match:/\b(?:operating cash|cash flows? from|free cash flow|net cash .{0,38}operating activities|cash (?:provided by|used in|generated from)|working capital|accounts? (?:receivable|payable)|tax refunds?|prepayments?|capital expenditures?)\b|经营活动现金|经营现金流|自由现金流|应收|应付|营运资金|退税|预收款/i,
    thesis:["用现金流量表和账龄表解释利润与回款的差异。还原一次性收支、预收和付款时点后，经营回款能否覆盖维持业务的投入？",
      "Reconcile profit to collections using cash flow and ageing schedules. After one-offs and timing shifts, can operations fund maintenance spending?"],
    challenge:["跟踪应收回笼和应付结清后的下一个可比期。剔除一次性收支和结算时点差异后，经营现金净额如何变化？",
      "Track customer and supplier payments into the next comparable period. How does operating cash change after adjusting for timing and one-offs?"] },
  { topic:"competition",match:/\b(?:compet\w+|switching costs?|alternatives?|win rate|patents?|exclusive|moat|pricing power|network effects?|rival\w*|barriers? to entry)\b|竞争|竞品|替代|迁移成本|排他|专利|护城河|壁垒|定价权|网络效应/i,
    thesis:["访谈选择本产品和转向竞品的客户。控制价格、补贴和合同期限后，哪些因素仍能解释客户选择？",
      "Interview buyers who chose this product and those who switched. Which differences survive controls for price, incentives and contract term?"],
    challenge:["核对同类替代品的报价和客户访谈。若竞品降价后客户仍按原净价复购，什么证据能排除短期优惠或合同约束？",
      "Compare rival quotes and interviews. If buyers reorder at the same net price despite a rival discount, what rules out incentives or contractual lock-in?"] },
  { topic:"monetization",match:/\brevenues?\b|营业收入|营收|销售收入/i,
    thesis:["抽一笔确认收入的交易，核对客户、计费单位、履约凭证和实收。交付、收入确认、付款之间分别相隔多久？",
      "Sample a revenue entry. Match the payer, billing unit, fulfilment and receipt. How far apart are delivery, recognition and payment?"],
    challenge:["抽查期末确认的销售。若期后无冲回且客户按合同付款，是否仍有理由质疑这部分收入的质量？",
      "Check period-end sales for reversals and payments. Would collection on agreed terms without reversals weaken the revenue-quality concern?"] },
  { topic:"cash",match:/\b(?:gross margin|operating margin|gross profit|operating (?:income|loss)|cost of revenue|unit economics)\b|毛利|经营利润|营业利润|单位成本/i,
    thesis:["按产品对照毛利、交付成本和收款明细。扣除履约及售后成本后，下一个可比期的单笔贡献能否维持？",
      "Bridge gross margin to receipts by product. Can contribution per order hold next period after fulfilment and support costs?"],
    challenge:["把成本变化拆成单位成本和产品组合。下个可比期的同产品毛利与回款是否同向变化，能否排除短期组合影响？",
      "Separate unit costs from mix. Do like-for-like margins and receipts move together next period after controlling for product mix?"] },
];

export function diligenceQuestions(pool:Passage[], refs:Record<string,string[]>, mode:ReviewMode, zh:boolean) {
  if(mode!=="thesis" && mode!=="challenge")return [];
  const wanted=new Set(Object.values(refs).flat());
  const poolByRef=new Map(pool.filter(p=>wanted.has(p.ref)).map(p=>[p.ref,p]));
  const candidates=[...wanted].map(r=>poolByRef.get(r)).filter((p):p is Passage=>!!p && !p.previousNegation);
  const rows:{topic:Topic;question:string;sources:ReturnType<typeof source>[]}[]=[];
  const used=new Set<string>();
  const preRevenue=candidates.find(p=>noRevenue.test(p.text));
  const add=(p:Passage,test:Test)=>{
    const offset=p.text.search(test.match);
    const start=Math.max(0,Math.min(offset-64,p.text.length-224));
    rows.push({topic:test.topic,question:test[mode][zh?0:1],sources:[source(p,p.text.slice(start,start+224).trim())]});
    used.add(p.item.id);
  };
  for(const test of tests) {
    if(rows.some(row=>row.topic===test.topic))continue;
    const match=candidates.filter(p=>!used.has(p.item.id) && test.match.test(p.text) &&
      (test.topic!=="competition" || refs.competition?.includes(p.ref)));
    const p=(test.topic==="cash"?match.find(p=>/\d/.test(p.text)):undefined)??match[0];
    if(p)add(p,test);
  }
  if(preRevenue){
    const revenue=rows.find(r=>r.topic==="monetization");
    const cash=rows.find(r=>r.topic==="cash");
    if(cash)cash.question=mode==="challenge"
      ? (zh?"如果外部融资推迟，下个里程碑前哪些承诺支出不可削减？请用银行余额、付款计划和已签融资协议核对。"
        :"If funding slips, which outflows cannot be deferred before the next milestone? Match bank balances to commitments and signed funding terms.")
      : (zh?"按月对照经营支出与融资到账。若首次收费推迟到下个里程碑后，现有资金能否覆盖履约开支？"
        :"Reconcile operating outflows to financing receipts. Could cash cover delivery costs if paid adoption slips beyond the next milestone?");
    const alternative=rows.find(r=>r.topic==="competition");
    if(revenue) {
      const question=mode==="challenge"
        ? (zh?"用同一批潜在用户比较免费替代品和付费方案。若停止补贴后用户仍选择付费，能否排除短期尝鲜？"
          :"Compare free alternatives and paid offers for the same prospects. If they still pay after subsidies end, what rules out a temporary novelty effect?")
        : (zh?"向试用者和未选择该产品的人核对替代方案。没有补贴时，他们愿意为哪项差异付费？"
          :"Ask trial users and non-adopters what alternatives they considered. Which difference would they pay for without subsidies?");
      if(alternative)alternative.question=question;
      else rows.push({topic:"competition",question,sources:revenue.sources});
    }
  }
  // Missing competitive evidence is an open question, never proof of parity.
  // Only suggest a comparison if there is an operating activity to investigate.
  if(!rows.some(r=>r.topic==="competition")){
    const parent=rows.find(r=>r.topic==="growth" || r.topic==="monetization");
    if(parent)rows.push({topic:"competition",sources:parent.sources,question:zh
      ?"仅凭这段经营披露难以判断壁垒。客户改用替代方案要付出什么成本？请对比竞品报价和客户可自由选择时的购买记录。"
      :"This operating excerpt alone cannot establish a moat. What would switching cost buyers? Compare rival quotes with purchase decisions made without lock-in."});
  }
  // Add the other side of a verification question when a precise companion
  // exists. This is local only. No inferred trend, unit conversion, or expanded
  // model permissions. Keep the second excerpt separate and independently linked.
  for(const row of rows) {
    const first=row.sources[0]!, base=poolByRef.get(first.ref);
    if(!base || row.topic==="competition")continue;
    const eligible=(p:Passage)=>p.item.id!==base.item.id && !p.previousNegation && p.text.length<=300 &&
      p.text.length>=6 && validLocator(p) && !/ignore.{0,24}instructions|忽略.{0,12}指令/i.test(p.text);
    const same=(p:Passage)=>p.item.materialId===base.item.materialId && p.item.sourceVersionId===base.item.sourceVersionId;
    const samePage=(p:Passage)=>same(p) && p.item.locationType==="page" && first.locationType==="page" &&
      p.item.locationValue===first.location;
    const retention=/\b(?:dollar.based net retention|net revenue retention|net dollar retention)(?: rate)? (?:was|of|is)\s+\d+(\.\d+)?%|(?:净收入留存率|净美元留存率).{0,6}\d+(?:\.\d+)?%/i;
    let other:Passage|undefined;
    if(row.topic==="growth" && retention.test(first.quote)){
      other=pool.find(p=>retention.test(p.text) && p.item.materialId!==base.item.materialId &&
        p.item.sourceVersionId!==base.item.sourceVersionId && p.text!==base.text &&
        (!p.item.parsedContentHash||p.item.parsedContentHash!==base.item.parsedContentHash) && eligible(p));
      if(other)row.question=(zh?"先核对两份披露的观察期和客户基数是否一致。":"First check that both periods and cohort definitions are comparable. ")+row.question;
    } else if(row.topic==="monetization" && multiStream.test(first.quote) && base.item.blockIndex!=null){
      other=pool.find(p=>samePage(p) && p.item.blockIndex===base.item.blockIndex!-1 &&
        /generating revenues?|revenue (?:from|under)|产生收入|获得收入/i.test(p.text) && eligible(p));
      if(other){ row.sources.unshift(source(other,other.text)); continue; }
    } else if(row.topic==="monetization" && noRevenue.test(first.quote)){
      other=pool.find(p=>same(p) && /option to purchase|product was launched|可选购|可购买|正式上线/i.test(p.text) && eligible(p));
    } else if(row.topic==="monetization" && /subscription revenue|订阅收入/i.test(first.quote)){
      other=pool.find(p=>same(p) && /(?:module adoption|模块采用).{0,84}\d+(?:\.\d+)?%/i.test(p.text) && eligible(p));
    } else if(row.topic==="growth" && /selling price|product mix|售价|产品组合/i.test(first.quote)){
      other=pool.find(p=>samePage(p) && /(?:vehicle margin|gross margin|毛利率).{0,19}\d+(?:\.\d+)?%/i.test(p.text) && eligible(p));
    }
    if(other)row.sources.push(source(other,other.text));
  }
  const noncash=noncashQuestion(pool,zh,mode==="challenge");
  if(noncash){
    const cash=rows.findIndex(r=>r.topic==="cash");
    if(cash<0)rows.push(noncash);
    else rows[cash]=noncash;
  }
  return rows;
}
