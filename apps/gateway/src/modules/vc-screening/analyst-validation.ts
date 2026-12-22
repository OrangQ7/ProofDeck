import { source } from "./source-reference.js";
import { bindFragmentLabels, quotedCountPair } from "./analyst-fragments.js";
import { transitionIssue } from "./business-facts.js";
import { consistencyIssue, numericIssue } from "./analyst-checks.js";
import { shipmentContext, shipmentIssue } from "./analyst-shipments.js";
import { semanticIssue } from "./analyst-semantics.js";
import { liquidityIssue } from "./analyst-liquidity.js";
import { validLocator as originalLocation } from "../../../../shared/memo-source.js";
import { endsInNegation, transaction, type Passage, type ReviewMode } from "./analyst-tools.js";
import type { FinancialRow } from "./financial-tables.js";

export const kinds = { thesis: ["thesis","condition","falsifier"], crosscheck: ["tension","consistent"],
  challenge: ["objection","rebuttal"], ask: ["answer","gap"] };

export { source } from "./source-reference.js";
/** The model chooses a ref, never a filename or a page. Check any redundant
 * locator it returns rather than silently displaying a different reference. */
export function validLocator(p:Passage) {
  const e=p.item;
  return !!e.materialId && !!clean(e.materialTitle) && e.aiProcessingAllowed && !e.disabledAt && !e.publicLead &&
    e.evidenceType!=="analyst_note" && originalLocation(e.quotedText==null?{...e,quotedText:p.text}:e);
}
export function clean(s: unknown) { return typeof s === "string" ? s.replace(/\s+/g, " ").trim() : ""; }
function numbers(text: string): string[] {
  return text.normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/百分之\s*(\d+(?:\.\d+)?)/g,"$1%").replace(/(\d)\s*per\s*cent\b/gi,"$1%")
    .replace(/(\d)\)?\s*%(?!\s*(?:change|growth)\b)/gi,"$1%").match(/\d+(?:\.\d+)?%?/g) ?? [];
}
// Verbatim substrings can still clip a decimal, thousands separator or percent sign.
// Retain nearby words for meaning (e.g. "net loss of"), but never use additional
// digits to authorize a model claim or add unquoted text to the displayed citation.
function citationContext(p: Passage, quote: string) {
  const text = p.item.quotedText?.replace(/\s+/g," ") ?? p.text;
  const start = p.offset ?? text.indexOf(p.text);
  if(start<0 || text.slice(start,start+p.text.length)!==p.text || !p.text.includes(quote)) return null;
  let result:string|null=null;
  for (let i = text.indexOf(quote,start); i !== -1 && i+quote.length<=start+p.text.length; i = text.indexOf(quote, i + 1)) {
    const before = text.slice(Math.max(i-75,0),i);
    const after = text.slice(i+quote.length,i+quote.length+45);
    // A bare ceiling from a planned raise cannot stand for cash received.
    if (/\b(?:raise|raising|offer(?:ing)?)\b[^;.!?]{0,20}\bbetween\s*(?:USD|GBP|EUR|[$£€])?\s*\d[\d,.]*\s*(?:million|thousand|[mk])?\s+and\s*(?:USD|GBP|EUR|[$£€])?\s*$/i.test(before) &&
        /^(?:USD|GBP|EUR|[$£€])?\s*\d/i.test(quote)) continue;
    if (/^\d/.test(quote) && /\d[.,，．]?$/.test(before)) continue;
    if (/\d$/.test(quote) && /^(?:[.,，．]?\d|\)?\s*(?:[%％]|per\s*cent\b))/i.test(after)) continue;
    if (/^[a-z]/i.test(quote) && /[a-z]$/i.test(before) || /[a-z]$/i.test(quote) && /^[a-z]/i.test(after)) continue;
    // Keep semantic qualifiers immediately outside a clipped quote. Spelling
    // out "Q3" protects the period without introducing a new digit as evidence.
    const nearest = before.replace(/\bQ([1-4])\b/gi,(_,q)=>["","first","second","third","fourth"][Number(q)]+" quarter")
      .replace(/第?([1-4])(季度|财季)/g,(_,q,unit)=>"第"+"一二三四"[Number(q)-1]+unit);
    const left = nearest.split(/[\d;；。!?！？,\n，]|\.\s+/).at(-1) ?? "";
    // Keep an immediate activation caveat even when the excerpt ends at
    // the amount. A comma before any other disclosure still ends the context.
    const right = after.match(/^[^\d;；。!?！？,\n，]*(?:[,，]\s*(?:not (?:yet )?(?:live|effective|activated)\b|(?:尚未|未|待)生效))?/i)?.[0].split(/\.\s+/)[0] ?? "";
    const context=left+quote+right;
    if(result!==null && result!==context)return null; // Require a longer unambiguous quotation.
    result=context;
  }
  return result;
}
export type Basis = "disclosure"|"calculation"|"inference"|"unresolved";
export type Finding = { kind: string; analysis: string; verify: string; sources: ReturnType<typeof source>[]; basis:Basis };
function classify(kind:string, analysis:string, sources: Finding["sources"], calculated:boolean):Basis {
  if (kind==="gap" || kind==="tension" || /待核实|有待确认|未披露|待确认|无法确认|unknown|unresolved|not disclosed|unverified/i.test(analysis)) return "unresolved";
  if (kind!=="answer" || /推断|表明|说明|意味着|若|可能|预计会|因此|投资|可持续|证明|[?？]|\b(?:suggests?|implies|indicates|could|if|may|therefore|proves?|sustainable|invest\w*)\b/i.test(analysis)) return "inference";
  if (calculated) return "calculation";
  // A paraphrase can contain an extra assumption. Only label direct
  // quotations as disclosures. Neither a quote nor a reviewer verifies truth.
  const literal = clean(analysis).replace(/[。.]+$/,"");
  return sources.some(s=>literal.length>=6 && s.quote.includes(literal)) ? "disclosure" : "inference";
}
export type Issue = { code: string; round: number; kind?: string; index?: number };
type Slot = { kind?: string; finding?: Finding; code?: string };
type Terms = ReturnType<typeof transaction>;
// Only the two results returned by the same-price calculator can introduce
// numbers not in the quotes. Bind every occurrence to the result it describes.
function calculationScope(text:string, derived:string[], currency:string) {
  const s=text.normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g,"$1").replace(/(\d)\s+(?=%)/g,"$1");
  const marks:Record<string,string[]>={USD:["USD","US$","$","美元"],GBP:["GBP","£","英镑"],EUR:["EUR","€","欧元"],
    CNY:["CNY","RMB","人民币","元","¥"],HKD:["HKD","HK$","港元","港币"]};
  const code=/(?:[A-Z]{2}\$|[A-Z]{3}|人民币|美元|欧元|英镑|港币|港元|元|[¥$£€])$/;
  const right=/^(?:[A-Z]{2}\$|[A-Z]{3}\b|人民币|美元|欧元|英镑|港币|港元|元|[¥$£€])/;
  const known=/^(?:usd|gbp|eur|cny|rmb|hkd|cad|aud|jpy|sgd|chf|inr)\b/i;
  const found=new Set<string>();
  for(const m of s.matchAll(/\d+(?:\.\d+)?%?/g)){
    const n=m[0];
    if(!derived.includes(n))continue;
    found.add(n);
    let before=s.slice(Math.max(0,m.index!-70),m.index).trim();
    const after=s.slice(m.index!+n.length).trim();
    const start=before.match(code)?.[0]??before.slice(-3).match(known)?.[0]?.toUpperCase();
    const end=after.match(right)?.[0]??after.match(known)?.[0]?.toUpperCase();
    const pct=n.endsWith("%");
    if([start,end].some(tag=>tag&&(pct||!(marks[currency]??[currency]).includes(tag))))return false;
    if(start)before=before.slice(0,-start.length).trim();
    if(/^(?:thousand|million|billion|[kmb]\b|千|万|亿)/i.test(after))return false;
    const label=before.replace(/(?:[:=]|is|was|of|equals?|would be|约为|为|是|约|达)\s*$/i,"").trim();
    if(pct?!/(?:entry (?:stake|ownership)|ownership at entry|入场(?:持股比例|股比|持股)|本基金股比)$/i.test(label)
      :!/(?:post[- ]money(?: valuation)?|投后(?:估值)?)$/i.test(label))return false;
  }
  return derived.every(n=>found.has(n));
}
type Context = { sent: Map<string, Passage>; pool?: Passage[]; mode: ReviewMode; terms: Terms | undefined; maxSources?: 4 | 8; financialRows?: FinancialRow[]; heldRefs?: Set<string> };

function check(raw: unknown, {sent, pool, mode, terms, maxSources=4, financialRows, heldRefs}: Context): Slot {
  const f = raw as Partial<Record<"kind"|"analysis"|"verify"|"sources",unknown>> | null;
  const kind = clean(f?.kind), analysis = clean(f?.analysis), verify = clean(f?.verify);
  if (!kinds[mode].includes(kind)) return {code:"invalid_kind"};
  if (!analysis || !verify || analysis.length > 1000 || verify.length > 500) return {kind,code:"invalid_text"};
  if (!Array.isArray(f?.sources) || !f.sources.length || f.sources.length > maxSources) return {kind,code:"source_count"};
  const documents: Passage["item"][] = [], refs = new Set<string>(), sources: Finding["sources"] = [];
  const contexts: string[] = [];
  const bindings: (FinancialRow | undefined)[] = [];
  for (const s of f.sources) {
    const p = sent.get(s?.ref);
    if (!p) return {kind,code:"unknown_ref"};
    if (!validLocator(p) || p.ref!==s.ref ||
        Object.entries({file:p.item.materialTitle,title:p.item.materialTitle,location:p.item.locationValue,
          page:p.item.locationType==="page"?p.item.locationValue:null,locationType:p.item.locationType,
          evidenceId:p.item.id,sourceVersionId:p.item.sourceVersionId,materialId:p.item.materialId})
          .some(([key,value])=>Object.hasOwn(s,key) && (value===null||String(s[key])!==value)))
      return {kind,code:"source_mismatch"};
    // When citing a complete short excerpt the server can copy the source directly.
    // A supplied quote is always checked, even if the model also set whole=true.
    const quote = s.whole === true && s.quote === undefined ? p.text.trim() : clean(s.quote);
    if (quote.length < 6 || quote.length > 160) return {kind,code:"quote_length"};
    const context = citationContext(p,quote);
    if (context === null) return {kind,code:"quote_mismatch"};
    refs.add(p.ref);
    if (sources.some(s=>s.evidenceId===p.item.id && s.quote===quote)) continue;
    // Hash of the whole parsed file, not of the individual evidence block.
    if (!documents.some(d=>d.materialId===p.item.materialId ||
      (d.sourceVersionId && d.sourceVersionId===p.item.sourceVersionId) ||
      (d.parsedContentHash && d.parsedContentHash===p.item.parsedContentHash) ||
      (d.storageFileId && d.storageFileId===p.item.storageFileId))) documents.push(p.item);
    contexts.push(context);
    // The last ref contains the numbers. A label, heading or a neighbouring
    // row can never authorize a value on its own.
    const bound=financialRows?.find(row => row.refs.at(-1) === p.ref);
    if(bound && (bound.title!==p.item.materialTitle || bound.page!==p.item.locationValue))return {kind,code:"source_mismatch"};
    if(bound && quote!==p.text.trim()){
      const values=bound.values.filter(v=>v!==null).map(v=>Math.abs(v!));
      if(numbers(quote).some(n=>values.filter(v=>v===Number(n)).length>1))return {kind,code:"ambiguous_cell"};
    }
    bindings.push(bound);
    sources.push(source(p, quote));
  }
  if (mode === "crosscheck" && documents.length < 2) return {kind,code:"distinct_files"};
  const claim=analysis+" "+verify;
  if(kind!=="gap" && heldRefs?.size && /\d/.test(claim)){
    const asserted=new Set(numbers(claim).map(n=>Number(n.replace("%",""))));
    for(const s of sources){
      if(!heldRefs.has(s.ref) || !/\d/.test(s.quote))continue;
      // A wrapped count can clarify a thesis, but can never supply a figure.
      if(mode!=="thesis" || numbers(s.quote).some(n=>asserted.has(Number(n.replace("%","")))) ||
        !sources.some(next=>quotedCountPair(sent.get(s.ref)!,s.quote,sent.get(next.ref)!,next.quote)))
        return {kind,code:"financial_scope_unverified"};
    }
  }
  const allowed = new Set(sources.flatMap(s => heldRefs?.has(s.ref)&&kind!=="gap"?[]:numbers(s.quote)));
  let calculated=false;
  if (terms && "postMoney" in terms && terms.refs.every(r => refs.has(r))) {
    const derived=[String(terms.postMoney),...(terms.entryPct!=null?[terms.entryPct+"%"]:[])];
    const used=numbers(analysis+" "+verify).filter(n=>derived.includes(n)&&!allowed.has(n));
    if(used.length) {
      // Citing an unrelated sentence in a long block does not cite its deal terms.
      const quoted=terms.refs.map(ref=>{
        const p=sent.get(ref)!;
        const text=sources.filter(s=>s.ref===ref).map(s=>s.quote).join("\n");
        return {...p,text,item:{...p.item,quotedText:text}};
      });
      const replay=transaction(quoted);
      if(!("postMoney" in replay) || replay.postMoney!==terms.postMoney || replay.entryPct!==terms.entryPct || replay.currency!==terms.currency)
        return {kind,code:"missing_calculation_inputs"};
      if(!calculationScope(analysis+" "+verify,used,terms.currency!))return {kind,code:"calculation_mismatch"};
      for(const n of used) allowed.add(n);
      calculated=numbers(analysis).some(n=>used.includes(n));
    }
  }
  if (numbers(analysis+" "+verify).some(n=>!allowed.has(n))) return {kind,code:"unsupported_number"};
  const fragmentIssue=bindFragmentLabels(sources,sent,contexts,analysis+" "+verify);
  if(fragmentIssue)return {kind,code:fragmentIssue};
  const joined = new Set<number>();
  for (const [i,s] of sources.entries()) {
    const p=sent.get(s.ref)!;
    if (!p.previousNegation || !p.text.startsWith(contexts[i]!)) continue;
    const prev=sources.find(x=>x.evidenceId===p.previousNegation && endsInNegation.test(x.quote) &&
      sent.get(x.ref)?.item.quotedText.trimEnd().endsWith(x.quote));
    if (!prev) return {kind,code:"clipped_qualifier"};
    const space=/[a-z]$/i.test(prev.quote)?" ":"";
    joined.add(i);
    contexts[i]=prev.quote+space+contexts[i];
  }
  // Adjacent shipment headings may disqualify a period. They cannot
  // authorize numbers outside this finding's submitted quotations.
  if (/(?:shipments?|shipped|出货|发货)/i.test(analysis+" "+verify)) {
    const quotes=sources.map(s=>({passage:sent.get(s.ref)!,quote:s.quote}));
    const nearby=pool ? shipmentContext(pool,sent) : sent;
    const issue=shipmentIssue(analysis,quotes,nearby) ?? shipmentIssue(verify,quotes,nearby);
    if (issue) return {kind,code:issue};
  }
  const originals=sources.map(s=>sent.get(s.ref)!.text);
  const code = consistencyIssue(analysis, sources.map(s => s.quote), contexts, bindings, originals);
  if (code) return {kind,code};
  if (contexts.some((text,i)=>{
    const quote=sources[i]!.quote;
    const left=text.slice(0,text.indexOf(quote));
    return !joined.has(i) && endsInNegation.test(left);
  }))return {kind,code:"clipped_qualifier"};
  const assumed=semanticIssue(verify,contexts) ?? transitionIssue(verify,contexts) ?? liquidityIssue(verify,contexts,originals);
  if(assumed)return {kind,code:assumed};
  // A next step can repeat a factual figure. A copied number with the wrong
  // unit or scope is just as misleading there as in the main conclusion.
  if (/\d/.test(verify)) {
    const issue = numericIssue(verify,contexts,bindings,originals);
    if (issue) return {kind,code:issue};
  }
  // Supply the exact table title, units and section to the reviewer and
  // evidence drawer only after the claimed numbers have been validated.
  // Automatically attached context never authorizes an extra number.
  const basis=classify(kind,analysis,sources,calculated);
  const attached=new Set<string>();
  for(const row of bindings){
    if(!row)continue;
    const value=sent.get(row.refs.at(-1)!)!;
    for(const ref of [...row.refs,...row.headingRefs]){
      // Preserve the selected cells. A value row only needs expansion when
      // it also serves as a section heading for a different cited row.
      if(ref===value.ref)continue;
      const p=sent.get(ref);
      if(!p||p.ref!==ref||!validLocator(p)||p.item.locationType!=="page" ||
        p.item.sourceVersionId!==value.item.sourceVersionId || p.item.materialId!==value.item.materialId ||
        p.item.materialTitle!==value.item.materialTitle || (row.refs.includes(ref)&&p.item.locationValue!==row.page))
        return {kind,code:"missing_table_context"};
      if(attached.has(ref))continue;
      if(!p.text.trim()||p.text.length>160||citationContext(p,p.text)===null)
        return {kind,code:"missing_table_context"};
      attached.add(ref);
      // Several partial quotes from a single heading are still only one
      // context line. Keep its original position in the displayed sources.
      const index=sources.findIndex(s=>s.ref===ref);
      if(index<0){
        if(sources.length>=32)return {kind,code:"missing_table_context"};
        sources.push(source(p,p.text));
      }else{
        sources[index]=source(p,p.text);
        for(let i=sources.length-1;i>index;i--)if(sources[i]!.ref===ref)sources.splice(i,1);
      }
    }
  }
  return {kind, finding:{kind,analysis,verify,sources,basis}};
}

function duplicate(a: Finding, b: Finding) {
  return a.kind === b.kind && a.analysis === b.analysis;
}

// Preserve a slot for every rejected row. A repeated good row cannot fill a failed slot.
export function validateRows(raw: unknown, ctx: Context, previous?: Slot[],
  observe?:(value:unknown,index:number,checked:Slot)=>void): Slot[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > 4) return previous ?? [];
  const fixed = ctx.mode === "thesis" || ctx.mode === "challenge";
  const expected = kinds[ctx.mode];
  const rows = raw.map((r,index)=>{
    const checked=check(r,ctx);
    // Record the actual submission before sorting or labelling an unknown section.
    observe?.(r,index,checked);
    return checked;
  });
  if (previous?.length) {
    const slots = previous.slice();
    const holes = slots.flatMap((s,i)=>s.finding ? [] : [i]);
    const remaining = rows.filter(r=>!r.finding || !slots.some(s=>s.finding && duplicate(r.finding!,s.finding)));
    if (remaining.length > holes.length) return slots;
    // Bind labelled repairs before generic ones, regardless of response order.
    for (const i of holes.sort((a,b)=>Number(!!slots[b]?.kind)-Number(!!slots[a]?.kind))) {
      const slot = slots[i]!;
      const j = remaining.findIndex(r=>!slot.kind || slot.kind===r.kind);
      if (j < 0) continue;
      const r = remaining.splice(j,1)[0]!;
      if (!r.finding || !slots.some(s=>s.finding && duplicate(r.finding!,s.finding))) slots[i] = r;
    }
    return slots;
  }
  for (const [i,row] of rows.entries()) {
    if (row.finding && rows.slice(0,i).some(s=>s.finding && duplicate(row.finding!,s.finding))) {
      row.kind=row.finding.kind;
      delete row.finding;
      row.code="duplicate_finding";
    }
  }
  if (ctx.mode==="thesis") {
    // Keep a single slot per role. Two different drafts of the same role
    // are ambiguous. Ask for that role again, keeping other verified slots.
    const unknown=rows.filter(r=>!r.kind);
    if(unknown.length && rows.length>expected.length)return expected.map(kind=>({kind,code:"invalid_kind"}));
    return expected.map(kind=>{
      const matches=rows.filter(r=>r.kind===kind);
      if(matches.length>1)return {kind,code:"duplicate_finding"};
      if(matches.length)return matches[0]!;
      const invalid=unknown.shift();
      if(invalid){invalid.kind=kind;return invalid;}
      return {kind,code:"missing_section"};
    });
  }
  if (fixed) {
    // The application owns section ordering. Never invent an absent section.
    for (const kind of expected) {
      if (!rows.some(r=>r.kind===kind)) {
        const unknown = rows.find(r=>!r.kind);
        if (unknown) unknown.kind = kind;
        else if (rows.length < 4) rows.push({kind,code:"missing_section"});
        else {
          // A full set of repeats cannot stand in for a required section.
          const extra = rows.findLastIndex((r,i)=>rows.slice(0,i).some(s=>s.kind===r.kind));
          rows[extra] = {kind,code:"missing_section"};
        }
      }
    }
    rows.sort((a,b)=>expected.indexOf(a.kind!) - expected.indexOf(b.kind!));
  }
  return rows;
}

export function failures(slots: Slot[], round: number): Issue[] {
  return slots.flatMap((s,index)=>s.finding ? [] :
    [{round,index,code:s.code ?? "invalid_row",...(s.kind?{kind:s.kind}:{})}]);
}
export function accepted(slots: Slot[]): Finding[] {
  return slots.flatMap(s=>s.finding ? [s.finding] : []);
}
