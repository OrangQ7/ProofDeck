import type { Passage,ReviewMode } from "./analyst-tools.js";
import { bindFiscalPeriods } from "./analyst-fiscal.js";
import { auditTables } from "./analyst-reconciliation.js";
import { compactRow, monetaryRow, normalizeFinancialTables, type FinancialRow } from "./financial-tables.js";

export function prepareFinance(pool:Passage[]){
  const audited=auditTables(pool,"crosscheck","");
  const verified=new Set(audited.reconciliations.flatMap(t=>t.rows.flatMap(r=>r.sources.map(s=>s.evidenceId))));
  const {facts,flags}=normalizeFinancialTables(pool,verified);
  bindFiscalPeriods(pool,facts);
  const passageById=new Map(pool.map(p=>[p.item.id,p])), byRef=new Map(pool.map(p=>[p.ref,p]));
  const byValueRef=new Map(facts.map(f=>[f.refs.at(-1)!,f]));
  const reconciliationIssues=[...audited.reconciliationIssues,...flags];
  const reconciliations=audited.reconciliations.flatMap(t=>{
    const bound=t.rows.map(r=>byValueRef.get(passageById.get(r.sources.at(-1)!.evidenceId)?.ref??""));
    const first=bound[0];
    const consistent=first && bound.every((r,i)=>r&&r.columns===first.columns&&
      r.values.length===t.columns&&r.values.every((v,j)=>v===t.rows[i]!.values[j]));
    if(!first||!consistent){
      reconciliationIssues.push({kind:t.kind,reason:"uncertain_columns",sources:t.sources});
      return [];
    }
    return [{...t,scope:first.columns}];
  });
  const heldRefs=new Set<string>(), pagesToCheck=new Set<string>();
  const pageKey=(p:Passage)=>JSON.stringify([p.item.materialId,p.item.sourceVersionId,p.item.locationValue]);
  for(const issue of reconciliationIssues){
    for(const s of issue.sources){
      const p=passageById.get(s.evidenceId);
      if(!p)continue;
      if(issue.kind==="statement")pagesToCheck.add(pageKey(p));
      else if(monetaryRow(p.text))heldRefs.add(p.ref);
    }
  }
  // A table with unreadable headings can leave numerical rows in search.
  // Keep them available as evidence but not as an established assertion.
  if(pagesToCheck.size)for(const p of pool){
    if(!pagesToCheck.has(pageKey(p))||byValueRef.has(p.ref))continue;
    const parsed=monetaryRow(p.text)??compactRow(p.text);
    if(parsed?.label && parsed.values.some(v=>v!==null))heldRefs.add(p.ref);
  }
  return {facts,reconciliations,reconciliationIssues,passageById,byRef,heldRefs};
}

type Book = ReturnType<typeof prepareFinance>;
export function relevantFinance(book:Book,mode:ReviewMode,question:string,ranked:Passage[]){
  const broad=mode!=="ask";
  const cash=/现金|融资|回购|退税|筹资|cash|financing|buyback|repurchase|refund|\bFCF\b/i.test(question);
  const operating=/经营|营业|利润|费用|研发|亏损|operating|income|expense|profit|research|GAAP|R&D|margin/i.test(question);
  const sales=/收入|营收|销售|revenue|sales|gross|cost|成本/i.test(question);
  const proceeds=/募资|用途|融资|资金|募集|proceeds|offering|raise|funds?/i.test(question);
  const hitIds=new Set(ranked.map(p=>p.item.id));
  const hitPages=new Set(ranked.map(p=>JSON.stringify([p.item.sourceVersionId,p.item.locationValue])));
  const include=(kind:string)=>broad||(kind==="proceeds"?proceeds:kind==="statement"?cash||sales||operating:
    kind==="operating"||kind==="research"?operating:cash);
  const reconciliations=book.reconciliations.filter(t=>include(t.kind));
  const reconciliationIssues=book.reconciliationIssues.filter(t=>include(t.kind)&&
    (t.kind!=="statement"||t.reason==="unbalanced"||t.sources.some(s=>{
      const p=book.passageById.get(s.evidenceId);
      return hitIds.has(s.evidenceId)||p&&hitPages.has(JSON.stringify([p.item.sourceVersionId,p.item.locationValue]));
    }))).slice(0,12);
  return {reconciliations,reconciliationIssues};
}

// Keep the data for an entire equation or skip it. Partial equations must
// not lend apparent support to a finding that mixes departments or periods.
export function financeForModel(book:Book,selection:ReturnType<typeof relevantFinance>,sent:Map<string,Passage>){
  const equations:Array<{kind:string;refs:string[];inputs:string[][];totalRefs:string[];
    sumInPrintedUnits:number[];scope:(string|number)[][]|null}>=[];
  const hold:object[]=[], selected:FinancialRow[]=[];
  let remaining=13500;
  function attachRefs(refs:string[],entryCost=0){
    const missing=[...new Set(refs)].filter(r=>!sent.has(r));
    const rows=missing.map(r=>book.byRef.get(r));
    if(rows.some(p=>!p))return false;
    const cost=entryCost+rows.reduce((n,p)=>n+p!.text.length+p!.item.materialTitle.length+100,0);
    if(cost>remaining||sent.size+missing.length>210)return false;
    remaining-=cost;
    for(const p of rows)sent.set(p!.ref,p!);
    return true;
  }
  function attach<T extends object>(group:T[],refs:string[],entry:T){
    if(!attachRefs(refs,JSON.stringify(entry).length))return false;
    group.push(entry);return true;
  }
  const refsOf=(sources:{evidenceId:string}[])=>sources.map(s=>book.passageById.get(s.evidenceId)?.ref??"");
  for(const t of selection.reconciliationIssues){
    const refs=refsOf(t.sources).slice(0,6);
    attach(hold,refs,{kind:t.kind,reason:t.reason,refs});
  }
  const priority=["cash","endingCash","financing","operating","research"];
  const ordered=selection.reconciliations.slice().sort((a,b)=>priority.indexOf(a.kind)-priority.indexOf(b.kind));
  for(const t of ordered){
    const refs=refsOf(t.sources);
    const inputs=t.rows.map(r=>refsOf(r.sources));
    const scope=t.scope?.map(c=>[c.period,c.currency,c.scale,c.currencyBasis]);
    attach(equations,refs,{kind:t.kind,refs,inputs,totalRefs:t.totalRefs,sumInPrintedUnits:t.totalValues,scope:scope??null});
  }
  const scopes=new Set<FinancialRow["columns"]>();
  for(const f of book.facts){
    if(f.marginValues||!f.refs.some(r=>sent.has(r))||!f.columns.length||selected.length>=32)continue;
    if(!scopes.has(f.columns)){
      const linked=attach(selected,[...f.refs,...f.headingRefs],f);
      if(!linked)continue;
      scopes.add(f.columns);
    }
  }
  // Columns are shared across sections. A later row can still have a distinct
  // section heading or a label that wraps onto its own line. Do not drop either.
  for(const row of book.facts){
    if(row.refs.some(ref=>sent.has(ref))&&(row.marginValues||scopes.has(row.columns)))
      attachRefs([...row.refs,...row.headingRefs]);
  }
  if(!equations.length&&!hold.length&&!selected.length)return undefined;
  return {
    rule:"Recompute only in the original column order. Scope columns are [period,currency,scale,origin]. A contextual currency is tentative. Never use held rows as established facts. An equation certifies arithmetic only. Each inputs group is one row in reading order, including any wrapped label. totalRefs identifies its table's total. Cite the final value ref of each row; the application attaches verified headers and label refs. Do not double-count financing components. Split comparisons into separate findings if necessary.",
    equations,hold,scopes:selected.map(f=>({row:f.refs,headers:f.headingRefs,columns:f.columns.map(c=>[c.period,c.currency,c.scale,c.currencyBasis])})),
  };
}
