import { compactRow, monetaryRow, readStatementPages, type FinancialRow } from "./financial-tables.js";
import type { StatementPassage } from "./source-reference.js";

type Metric = "revenue"|"net_income"|"net_income_parent"|"gross_margin";
type Cell = { metric:Metric; period:string; amount:number; unit:string; context:string[] };
export type StatementClaims = Map<string, Cell[]>;

// Only complete months with a printed start and end may enter dated briefs.
// Do not relabel a non-December fiscal year or a period since inception.
function durationLabel(range:string) {
  const [start,end] = range.split("/");
  if(!start?.endsWith("-01") || !end) return;
  if(new Date(Date.UTC(Number(end.slice(0,4)),Number(end.slice(5,7)),0)).getUTCDate()!==Number(end.slice(8)))return;
  const length = (Number(end.slice(0,4))-Number(start.slice(0,4)))*12 +
    Number(end.slice(5,7))-Number(start.slice(5,7))+1;
  if(length===12 && end.endsWith("-12-31"))return end.slice(0,4);
  if(![3,6,9,12].includes(length)) return;
  return end.slice(0,7)+"-"+length+"M";
}

function metricOf(row:FinancialRow, issuer:string):Metric|undefined {
  if(row.basis==="non-GAAP" || row.basis==="adjustment")return;
  const label=row.label.trim();
  if(/^(?:total (?:net )?|net )?(?:revenues?|net sales)(?:\s+\(including [^()]*related part(?:y|ies)[^()]*\))?$/i.test(label))return "revenue";
  if(/^gross margin$/i.test(label)&&row.marginValues)return "gross_margin";
  if(/^net (?:income|profit|loss)(?: \((?:income|loss)\))?$/i.test(label))return "net_income";
  // Only bind parent attribution when the recipient is explicitly identified.
  const m=label.match(/^net (?:income|profit|loss)(?: \((?:income|loss)\))? attributable to (.+)$/i);
  if(m) {
    const norm=(s:string)=>s.toLowerCase().replace(/\b(?:inc|ltd|holdings|corporation|plc|limited)\b/g,"").replace(/[\W_]/g,"");
    const name=norm(m[1]!);
    if(/^the (?:parent|company)$/i.test(m[1]!) || (name.length>=3&&name===norm(issuer)))return "net_income_parent";
  }
}

const rowStart=/^(?:(?:total (?:net )?|net )?revenues?|total net sales|net (?:income|loss|profit)|(?:GAAP )?gross margin)\b/i;
const section=/\b(?:consolidated statements? of|statements? of (?:operations|income|comprehensive)|financial (?:results|highlights|information by segment)|reconciliation of .*gaap|cash flows from operating activities)\b/i;
const timeHeading=/^(?:\(?unaudited\)?\s+)?(?:for (?:the )?)?(?:(?:three|six|nine|twelve) months|quarter|year) ended\b|^Q[1-4]\s+20\d\d\b.*%\s*Change/i;
const scaleHeading=/^\(?(?:all )?(?:amounts? )?in (?:[A-Z]{3} )?(?:thousands|millions|billions|units)\b/i;
const nonOperating=/\b(?:information by segment|segment information|statements? of cash flows|cash flows from operating activities|reconciliation of .*gaap|balance sheets?)\b/i;
const tableLike=(s:string)=>rowStart.test(s) && (
  /^(?:net (?:income|loss|profit) (?:before|attributable)|(?:total |net )?revenues? \(including)\b/i.test(s) ||
  !!compactRow(s) || /^(?:(?:total (?:net )?|net )?revenues?|total net sales|net (?:income|loss|profit)(?: \((?:income|loss)\))?)$/i.test(monetaryRow(s)?.label??"") ||
  /^(?:(?:total |net )?revenues?|(?:GAAP )?gross margin|net (?:income|loss))\s+[$£€(−+\d-]/i.test(s));

// The amount already came from a validated column. Recover the rounding
// interval of a compact summary, without changing the stored full-unit value.
// Do not infer precision for zeros, ambiguous matches or free-form text.
export function summaryStep(quote:string, amount:number) {
  if(!amount || !/^(?:(?:total |net )?revenues?|net (?:income|loss))\s/i.test(quote))return 0;
  const row=compactRow(quote);
  if(!row || row.margin || !row.values.length)return 0;
  const raw=quote.trim().split(/\s+/).slice(-row.changes.length-row.values.length,-row.changes.length);
  const steps=new Set<number>();
  for(const [i,v] of row.values.entries()){
    if(!v)continue;
    const value=/^net loss$/i.test(row.label)?-Math.abs(v):v;
    for(const scale of [1e3,1e6,1e9]){
      if(Math.abs(value*scale-amount)>1e-6)continue;
      const places=/\.(\d+)/.exec(raw[i]??"")?.[1]?.length??0;
      steps.add(scale/10**places);
    }
  }
  return steps.size===1?[...steps][0]!:0;
}

// A calendar quarter and its three-month range are comparable. Never
// collapse a fiscal quarter, a trailing period or a cumulative disclosure.
export function calendarSpan(period:string) {
  return period.replace(/^(20\d\d)-Q([1-4])$/,(_,y,q)=>y+"-"+String(3*Number(q)).padStart(2,"0")+"-3M");
}

// An empty entry means a table row was recognised but cannot safely be
// interpreted as a company total. Never retry it as free-form prose.
export function statementClaims(pool:StatementPassage[]):StatementClaims {
  const out:StatementClaims=new Map();
  const pages=new Map<string,StatementPassage[]>(), selected=new Set<string>();
  for(const p of pool){
    const k=p.item.sourceVersionId+"#"+p.item.locationValue;
    const group=pages.get(k);
    if(group)group.push(p);else pages.set(k,[p]);
  }
  const issuer=new Map<string,string>(), accepted=new Set<string>();
  for(const group of pages.values()){
    const name=group.findIndex(p=>/consolidated statements? of/i.test(p.text));
    const isTable=group.some(p=>section.test(p.text)&&p.text.length<110 || timeHeading.test(p.text) || scaleHeading.test(p.text));
    if(!isTable){
      // Equity rollforwards and continued tables often repeat a net loss
      // without a fresh header. It cannot be read as an undated point.
      for(const p of group)if(rowStart.test(p.text)&&
        (monetaryRow(p.text)?.values.length??0)>1 && !/\b20\d\d\b/.test(p.text))out.set(p.ref,[]);
      continue;
    }
    const ignore=group.some(p=>p.text.length<120&&nonOperating.test(p.text));
    const target=group.filter(p=>tableLike(p.text));
    if(!target.length)continue;
    for(const p of target)out.set(p.ref,[]);
    if(ignore || !group.some(p=>timeHeading.test(p.text)))continue;
    // A second scale on the same page can govern a different table.
    if(group.filter(p=>scaleHeading.test(p.text)).length>1)continue;
    selected.add(group[0]!.item.sourceVersionId);
    for(const p of group){
      if(name>0)issuer.set(p.ref,group[name-1]!.text);
      accepted.add(p.ref);
    }
  }
  if(!selected.size)return out;
  const byRef=new Map(pool.map(p=>[p.ref,p]));
  const {facts}=readStatementPages(pool.filter(p=>selected.has(p.item.sourceVersionId)),new Set(),accepted);
  for(const row of facts){
    const anchor=row.refs.at(-1)!;
    if(!accepted.has(anchor))continue;
    const metric=metricOf(row,issuer.get(anchor)??"");
    if(!metric)continue;
    const line=byRef.get(anchor)!;
    if(row.refs.some((r,i)=>Number(r)!==Number(anchor)-row.refs.length+1+i))continue;
    const context=[...new Set([...row.refs,...row.headingRefs])].filter(r=>r!==anchor);
    if(!context.length||context.some(r=>!byRef.has(r)))continue;
    // A since-inception start and end are not a fiscal reporting period.
    if(context.some(r=>/from inception/i.test(byRef.get(r)!.text)))continue;
    // Only keep the reporting currency. A repeated date with a different
    // denomination is a translated presentation, not a new operating fact.
    const main=row.columns[0]?.currency;
    if(row.columns.some((c,i)=>c.currency!==main && (i!==row.columns.length-1 || c.period!==row.columns[i-1]?.period)))continue;
    const cells: Cell[]=[];
    for(const [i,col] of row.columns.entries()){
      if(col.currency!==main)continue;
      const period=durationLabel(col.period);
      const amount=row.marginValues?row.values[i]:row.amounts[i];
      if(!period||amount==null||!Number.isFinite(amount))continue;
      const loss=/^net loss(?: attributable to .+)?$/i.test(row.label);
      cells.push({metric,period,amount:loss?-Math.abs(amount):amount,unit:row.marginValues?"percent":col.currency,
        context:context.map(r=>byRef.get(r)!.item.id)});
    }
    if(cells.length)out.set(line.ref,cells);
  }
  return out;
}
