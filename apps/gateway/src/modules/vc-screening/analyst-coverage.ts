import type { Passage,ReviewMode } from "./analyst-tools.js";
import type { Finding } from "./analyst-validation.js";

type Target={key:string;zh:string;en:string;topic:RegExp;match?:RegExp;measure?:"percentage"|"amount"|"explain"};
const targets:Target[]=[
  {key:"revenue",zh:"收入",en:"revenue",topic:/营收|(?<!经常性)收入|\b(?:net |total )?revenues?\b/i},
  {key:"netIncome",zh:"净利润或净亏损",en:"net income or loss",topic:/净利润|净亏损|净利(?!率)|\bnet (?:income|loss|profit)\b/i},
  {key:"opMargin",zh:"经营利润率",en:"operating margin",topic:/经营利润率|营业利润率|\boperating margin/i,measure:"percentage"},
  {key:"vehicleMargin",zh:"车辆毛利率",en:"vehicle margin",topic:/整车毛利率|车辆毛利率|vehicle margin/i,measure:"percentage"},
  {key:"grossMargin",zh:"整体毛利率",en:"gross margin",topic:/综合毛利率|整体毛利率|(?<!车辆)(?<!整车)毛利率|gross margin/i,measure:"percentage"},
  {key:"shipments",zh:"出货量",en:"shipments",topic:/出货|发货量|shipments?|units shipped/i},
  {key:"grants",zh:"获授人数",en:"award recipients",topic:/授予人数|获授|授予对象|grantees?|employees.{0,20}(?:granted|awarded)|granted.{0,25}employees/i,match:/授予|获授|grants?|grantees?|awarded/i},
  {key:"headcount",zh:"员工总数",en:"total headcount",topic:/公司总人数|员工总数|总员工数|总人数|headcount|total (?:number of )?employees/i},
  {key:"operations",zh:"经营现金流",en:"operating cash flow",topic:/经营(?:活动)?(?:现金|净流)|operating cash flow|cash.{0,24}operating activities/i},
  {key:"financing",zh:"筹资现金流",en:"financing cash flow",topic:/筹资(?:活动)?(?:现金|净流)|financing cash flow|cash.{0,24}financing activities/i},
  {key:"fundingSource",zh:"资金来源",en:"funding source",topic:/如何维持经营|资金来源|how.{0,22}(?:funded|financed)|source of (?:financing|funds)/i,match:/股东|借款|贷款|发股|融资|出资|shareholder|loan|financ|funded|proceeds/i,measure:"explain"},
  {key:"fcf",zh:"自由现金流",en:"free cash flow",topic:/自由现金流|free cash flow|\bFCF\b/i},
  {key:"endingArr",zh:"期末 ARR",en:"ending ARR",topic:/期末\s*ARR|(?:ending|total|period.end) ARR/i,match:/期末\s*ARR|(?:ending|total|period.end) ARR|annual recurring revenue/i},
  {key:"newArr",zh:"净新增 ARR",en:"net new ARR",topic:/(?:净?新增|增量)\s*ARR|\bnet[- ]new ARR/i},
  {key:"customers",zh:"客户数量",en:"customer count",topic:/客户(?:数|总数|量)|customer (?:numbers?|count)|number of customers|how many customers/i},
  {key:"growth",zh:"同比增速",en:"year-over-year growth",topic:/同比(?:增速|增长|增幅)|year.over.year growth|yoy growth/i,match:/同比|year.over.year|yoy/i,measure:"percentage"}
];

const gap=/尚未披露|未提供|未披露|没有披露|未见|未给出|不能|不代表|不等于|无法|不能据此|不足以|尚不明确|待补充|缺少|缺乏|不详|not (?:given|available|stated|provided|disclosed|reported|established|enough)|cannot|no evidence|insufficient|unknown|does not (?:report|establish|disclose|show)/i;
const recurring=/经常性收入|recurring revenue/i;
const twoPeriods=/两(?:个)?(?:财)?季|两个季度|两期|both (?:quarters|periods)|two (?:quarters|periods)/i;
const pct=/\d(?:\s*\))?\s*[%％]|\d\s*per\s*cent/gi;
const amount=/\d+(?:\.\d+)?/g;
const disambiguate=(text:string)=>text.normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g,"$1")
  .split(/[。;!?]|\.\s+|,|\b(?:whereas|while|but)\b|但(?:是)?/i)
  .flatMap(s=>s.split(/\s+(?:and|with)\s+(?=(?:net |total |operating |financing |free |gross )?(?:income|revenue|cash|profit|loss|margin|shipments|ARR|customers))|(?:和|而|及)(?=(?:净利|净亏|营收|收入|出货|毛利|经营|筹资|自由|客户))/i))
  .map(s=>s.trim()).filter(Boolean);
const matches=(t:Target,text:string)=>(t.match??t.topic).test(text);
export function coveragePlan(mode:ReviewMode,question:string,pool:Passage[],sent:Map<string,Passage>){
  const selected=mode==="ask"?targets.filter(t=>t.topic.test(t.key==="revenue"?question.replace(new RegExp(recurring.source,"gi"),""):question)):[];
  const goals=selected.length>1?selected:[];
  const multiple=twoPeriods.test(question);
  const hints:Record<string,string[]>={};
  let extra=3200;
  for(const t of goals){
    const hits=pool.filter(p=>matches(t,p.text)&&p.text.length<=500&&
      !/\b(?:forward.looking|safe harbor)\b/i.test(p.text));
    const score=(p:Passage)=>Number(sent.has(p.ref))*4+Number(/\d/.test(p.text))*2+Number(p.text.length<=160)
      +Number(t.key==="fundingSource"&&/borrowings|loans?|借款|proceeds from|融资款/i.test(p.text))*5;
    hits.sort((a,b)=>score(b)-score(a));
    const chosen:Passage[]=[];
    for(const p of hits){
      if(chosen.some(q=>q.item.sourceVersionId===p.item.sourceVersionId))continue;
      chosen.push(p);if(chosen.length===2)break;
    }
    for(const p of hits)if(chosen.length<3&&!chosen.includes(p))chosen.push(p);
    for(const p of chosen)if(!sent.has(p.ref)&&p.text.length+100<=extra&&sent.size<200){
      sent.set(p.ref,p);extra-=p.text.length+100;
    }
    hints[t.key]=chosen.filter(p=>sent.has(p.ref)).map(p=>p.ref);
  }
  const pairedARR=goals.some(t=>t.key==="newArr")&&goals.some(t=>t.key==="endingArr");
  const need=(t:Target)=>t.key==="growth"&&pairedARR||multiple&&["revenue","growth","opMargin"].includes(t.key)?2:1;
  const instructions=goals.map(t=>({field:t.en,required:need(t),candidateRefs:hints[t.key]}));
  function missing(rows:Finding[],zh:boolean){
    const fragments=rows.flatMap(f=>disambiguate(f.analysis));
    const absent=goals.filter(t=>{
      const lines=fragments.filter((s,i)=>{
        if(matches(t,s))return true;
        // "Q2 operating margin was (20)%, Q3 was (14)%." Carry only
        // an explicit period followed by a bare value, never a new topic.
        return multiple&&i>0&&matches(t,fragments[i-1]!)&&
          /^(?:第?[一二三四1-4]财?季(?:度)?|Q[1-4]|(?:the )?(?:next|previous|prior) quarter)\s*(?:为|是|was|at|to|reached|录得|达|则为)?\s*[(（$£€¥-]*\d/i.test(s);
      });
      if(lines.some(s=>gap.test(s)))return false;
      if(t.measure==="explain")return !lines.length;
      const counts=lines.reduce((n,line)=>{
        const statement=line.replace(/(?:19|20)\d{2}\s*年?|第?\d+财?季(?:度)?|(?:\bQ|\bFY)\d+\b|\d+\s*月/gi,"");
        const xs=t.measure==="percentage"?statement.match(pct):statement.replace(pct,"").match(amount);
        return n+(xs?.length??0);
      },0);
      if(counts<need(t))return true;
      if(t.key==="growth"&&pairedARR){
        return ["endingArr","newArr"].some(k=>!rows.some(f=>matches(goals.find(g=>g.key===k)!,f.analysis)&&matches(t,f.analysis)&&/\d\s*[%％]/.test(f.analysis)));
      }
      return false;
    });
    return absent.map(t=>zh?t.zh:t.en);
  }
  return {instructions:goals.length?instructions:undefined,missing};
}
