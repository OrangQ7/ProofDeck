import { extractAllClaimFields } from "./claim-service.js";
import type { Passage, conflictSources } from "./analyst-tools.js";
import { projected } from "./analyst-semantics.js";
import type { Finding } from "./analyst-validation.js";

type Conflict = ReturnType<typeof conflictSources>[number];
const topics = {
  revenue:/\brevenues?\b|\bsales\b|营收|营业收入|收入/,
  arr:/\barr\b|annual recurring revenue|年(?:度|化)?经常性收入/,
  mrr:/\bmrr\b|monthly recurring revenue|月(?:度)?经常性收入/,
  net_income:/net (?:income|profit|loss)|净利润|净利|净亏损/,
  headcount:/headcount|employees?|员工|雇员|职工/,
  customer_count:/customers?|clients?|客户/,
  gross_margin:/gross margin|毛利率/,
  retention:/retention|renewals?|churn|流失|留存|续费|续约/,
  cash:/cash|liquidity|receivables|现金|回款|应收|流动性/,
  contract:/agreements?|contracts?|orders?|pilots?|合同|协议|订单|试点/,
  approval:/approv|licen[sc]|regulat|审批|许可|获批|监管/,
  profit:/profit|income|loss|盈利|利润|亏损/,
};
const metrics=Object.entries(topics);
const subject=(s:string)=>metrics.filter(([,re])=>re.test(s.toLowerCase())).map(([k])=>k);
const adverse=/\b(?:not|never|no|without|restated|supersedes?|corrected|one[- ]time|non[- ]recurring|restructuring|refunds?|revoked|cancelled|canceled|terminated|declined|expired|churn|unpaid|overdue|non[- ]binding|conditional|provisional|disputed|uncertain)\b|未能|尚未|并未|并非|没有|更正|修订|重述|终止|取消|流失|下滑|一次性|非经常|退税|逾期|附条件|无约束力|撤回/i;

// Supplement the deal's recorded conflicts for freshly uploaded documents.
// Restrict automatic comparisons to self-contained, dated, simple disclosures.
// Qualifiers and multi-period statements require a reviewer, not a guessed match.
const differentScope=/\b(?:growth|grew|target|guidance|net new|contracted|non-gaap|adjusted|segment|product|regional|subscription|international|domestic|pro forma|subsidiary|vs|compared|approximately|about|increase|decrease|million or|excluding)\b|同比|环比|增长|下滑|目标|指引|调整后|分部|境外|境内|产品|订阅|净新增|约为|不含|子公司|其中|预计/i;
export function scopedConflicts(pool:Passage[], known:Conflict[], closed:Conflict[]=[]):Conflict[] {
  const groups=new Map<string,{metric:string,values:Map<number,string[]>}>();
  for (const p of pool) {
    const text=p.text;
    if (text.length>250 || !/(?:19|20)\d{2}/.test(text) || projected(text) || differentScope.test(text) ||
        text.match(/(?:19|20)\d{2}/g)?.length!==1 || !subject(text).length || p.item.evidenceType==="analyst_note") continue;
    const fields=extractAllClaimFields(text).filter(f=>f.metricKey && f.normalizedUnit && f.periodLabel!=="unspecified" &&
      f.normalizedValueNumeric!==null && Number.isFinite(f.normalizedValueNumeric));
    if(fields.length!==1)continue;
    const {metricKey,periodLabel,normalizedUnit,normalizedValueNumeric}=fields[0]!;
    if(!metricKey || !Object.hasOwn(topics,metricKey))continue;
    const scope=JSON.stringify([metricKey,periodLabel,normalizedUnit,
      /(?:付费|\b(?:paying|paid)\b)/i.test(text),/(?:活跃|\bactive\b)/i.test(text)]);
    const group=groups.get(scope)??{metric:metricKey,values:new Map<number,string[]>()};
    const refs=group.values.get(normalizedValueNumeric!)??[];
    refs.push(p.ref); group.values.set(normalizedValueNumeric!,refs); groups.set(scope,group);
  }
  const out=known.slice();
  for(const {metric,values} of groups.values()){
    if(values.size<2)continue;
    // Keep a representative of each distinct value at the front, even
    // when a single figure has been repeated across many documents.
    const groupsByValue=[...values.values()];
    const refs=[...groupsByValue.map(v=>v[0]!),...groupsByValue.flatMap(v=>v.slice(1))];
    if([...known,...closed].some(c=>c.metric===metric&&refs.every(r=>c.refs.includes(r))))continue;
    out.push({metric,kind:"value_mismatch",refs});
  }
  return out;
}

export function disputed(f:Finding,conflicts:Conflict[]) {
  const cited=new Set(f.sources.map(s=>s.ref));
  const claims=subject(f.analysis);
  return conflicts.filter(c=>c.refs.some(ref=>cited.has(ref)) &&
    (!claims.length || !Object.hasOwn(topics,c.metric) || claims.includes(c.metric)));
}

// Do not trust the author to have retrieved the strongest counterexample.
// Look across all permitted evidence, including documents outside the first
// retrieval window. These are leads for review, not established contradictions.
export function counterCandidates(pool:Passage[],findings:Finding[]) {
  return findings.map(f=>{
    const own=new Set(f.sources.map(s=>s.evidenceId));
    const versions=new Set(f.sources.map(s=>s.sourceVersionId));
    const keys=new Set(subject(f.analysis+" "+f.sources.map(s=>s.quote).join(" ")));
    const candidates:{p:Passage;weight:number}[]=[];
    for(const p of pool){
      if(own.has(p.item.id) || !adverse.test(p.text))continue;
      const overlap=subject(p.text).filter(t=>keys.has(t)).length;
      if(!overlap)continue;
      candidates.push({p,weight:overlap*2+Number(!versions.has(p.item.sourceVersionId))});
    }
    return candidates.sort((a,b)=>b.weight-a.weight).slice(0,3).map(c=>c.p);
  });
}
