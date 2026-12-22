import type { FinancialRow } from "../src/modules/vc-screening/financial-tables.js";
import type { Passage } from "../src/modules/vc-screening/analyst-tools.js";
import { prepareFinance } from "../src/modules/vc-screening/financial-review.js";

type Expected = {
  id:string; file:string; page:number; column:number; label:string; section:string; basis:string;
  amount:number; period:string; scale:number; currency:string; value:number; reused:boolean; unitPage:number;
};
type Equation = {id:string;terms:string[];reported:string;currency:string;scale:number;kind:string};
const key=(s:string)=>s.toLowerCase().replace(/\(\d+\)/g,"").replace(/[^\p{L}\d]/gu,"");

// Locate a printed cell by file, page, section, label and column alone.
// Only then may the evaluator read its expected value or scale.
function locate(facts:FinancialRow[],f:Expected){
  let rows=facts.filter(r=>r.title===f.file&&r.page===String(f.page)&&key(r.label)===key(f.label));
  if(rows.length>1){
    if(f.section==="research and development")rows=rows.filter(r=>/research and development/i.test(r.section));
    else if(/operating (?:income|result)/.test(f.section))rows=rows.filter(r=>/from operations/i.test(r.section));
    else if(f.section==="income statement")rows=rows.filter(r=>!/cost of sales/i.test(r.section));
  }
  const j=f.column-1;
  if(!rows.length || rows.some(r=>!r.columns[j]))return;
  const candidates=new Set(rows.map(r=>JSON.stringify([r.basis,r.amounts[j],r.columns[j]])));
  return candidates.size===1?rows[0]:undefined;
}
export function measureColumns(pool:Passage[],expected:Expected[]){
  const book=prepareFinance(pool);
  const results=expected.map(f=>{
    const row=locate(book.facts,f), j=f.column-1;
    if(!row)return {id:f.id,pass:false,error:"missing_or_ambiguous_location"};
    const column=row.columns[j]!, amount=row.amounts[j], value=row.values[j];
    const sources=row.refs.map(r=>book.byRef.get(r)), headers=row.headingRefs.map(r=>book.byRef.get(r));
    const sourceMatch=sources.length>0 && sources.every(p=>p&&p.item.materialTitle===f.file&&p.item.locationValue===String(f.page)
      &&p.item.quotedText.replace(/\s+/g," ").includes(p.text)) &&
      (f.scale===1||headers.some(p=>p?.item.materialTitle===f.file&&p.item.locationValue===String(f.unitPage)&&/\bin (thousands|millions|billions)\b/i.test(p.text)));
    const errors=Object.entries({source:sourceMatch,amount:amount===f.amount,printed:value===f.value,scale:column.scale===f.scale,
      currency:column.currency===f.currency,period:column.period===f.period,
      basis:!["GAAP","non-GAAP","adjustment"].includes(f.basis)||row.basis===f.basis})
      .filter(([,ok])=>!ok).map(([k])=>k);
    return {id:f.id,reused:f.reused,...column,amount,value,pass:errors.length===0,error:errors.join(","),sourceMatch};
  });
  return {results,verifiedTables:book.reconciliations.length,verifiedColumns:book.reconciliations.reduce((n,t)=>n+t.columns,0),
    held:book.reconciliationIssues.map(e=>({kind:e.kind,reason:e.reason,file:e.sources[0]?.title,page:e.sources[0]?.location}))};
}

export function checkEquations(rows:ReturnType<typeof measureColumns>["results"],checks:Equation[]){
  const byID=new Map(rows.map(row=>[row.id,row]));
  return checks.map(e=>{
    const parts=e.terms.map(id=>byID.get(id)), reported=byID.get(e.reported);
    if(!reported||[...parts,reported].some(r=>!r?.pass||r.currency!==e.currency||r.scale!==e.scale||r.amount==null))
      return {id:e.id,pass:false,error:"invalid_input"};
    const total=parts.reduce((sum,r)=>sum+r!.amount!,0);
    const residual=total-reported.amount!;
    return {id:e.id,pass:residual===0,residual};
  });
}
