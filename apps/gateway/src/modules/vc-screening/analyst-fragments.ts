import type { Passage } from "./analyst-tools.js";
import type { Finding } from "./analyst-validation.js";

function page(p:Passage){
  return JSON.stringify([p.item.materialId,p.item.sourceVersionId,p.item.locationType,p.item.locationValue]);
}
function adjacent(a:Passage,b:Passage){
  return a.item.locationType==="page" && !!a.item.sourceVersionId && a.item.blockIndex!=null &&
    b.item.blockIndex===a.item.blockIndex+1 && page(a)===page(b) && !b.offset &&
    a.item.quotedText.trimEnd().endsWith(a.text.trimEnd());
}
const countNoun=/^(?:(?:paying|active|enterprise|new|subscription)\s+)?(?:customers?|subscribers?|accounts?|users?|seats?|units?|deliveries|shipments?)\b|^(?:家|个|名|位|台)?(?:客户|用户|订阅者|交付量)/i;
// A page-wide table hold can also catch a sentence ending at a count.
// Only recognize a complete prose fragment and its explicitly quoted noun.
export function quotedCountPair(p:Passage,quote:string,next:Passage,nextQuote:string) {
  return quote===p.text.trim() && /(?:\b(?:with|had|have|serving|reached|added|were|including)\s+(?:over|more than|at least|about|nearly|approximately)|(?:拥有|服务|新增|覆盖)(?:超过|至少|约))\s*\d[\d,]*$/i.test(quote) &&
    adjacent(p,next) && next.text.trimStart().startsWith(nextQuote) && countNoun.test(nextQuote);
}
const partOf=/(?:\bof which|其中)\s*(?:USD|RMB|GBP|EUR|[$£€¥]|人民币)?\s*\d[\d,.]*\s*(?:thousand|million|billion|万|亿)?\s*$/i;
const qualifier=/^(?:(?:was|is|were|are|represents?|reflects?|in)\s+)?(?:net[- ]new ARR|annual recurring revenue|total ARR|new bookings|recurring revenue|净新增\s*ARR|为净新增\s*ARR)/i;
const footnote=/(vehicle margin|free cash flow|operating margin|gross margin|net income|net revenues?|cash reserve|经营利润率|自由现金流|整车毛利率)\s*[(（]?(\d{1,2})[)）]?(?=\s+(?:was|were|of|is|for|为|达))/i;

// Supplement a selected fact with same-page definitions. Keep independent refs
// for a row, its heading, and its footnotes; a label cannot supply a number.
export function attachFragments(pool:Passage[],sent:Map<string,Passage>){
  const links:{value:string;context:string;role:"continuation"|"definition"}[]=[];
  const pages=new Map<string,Passage[]>();
  for(const p of pool){
    if(p.item.locationType!=="page")continue;
    const key=page(p);
    if(!pages.has(key))pages.set(key,[]);
    pages.get(key)!.push(p);
  }
  let budget=2200;
  const include=(a:Passage,b:Passage,role:"continuation"|"definition")=>{
    if(links.length>=12)return;
    const missing=[a,b].filter(p=>!sent.has(p.ref));
    const cost=missing.reduce((n,p)=>n+p.text.length+80,0);
    if(cost>budget||sent.size+missing.length>210)return;
    budget-=cost;
    for(const p of missing)sent.set(p.ref,p);
    links.push({value:a.ref,context:b.ref,role});
  };
  for(const rows of pages.values())for(const [i,p] of rows.entries()){
    const next=rows[i+1];
    if(next&&(sent.has(p.ref)||sent.has(next.ref))&&partOf.test(p.text)&&qualifier.test(next.text)&&adjacent(p,next))
      include(p,next,"continuation");
    const hit=sent.has(p.ref)&&p.text.match(footnote);
    if(!hit)continue;
    const definitions=rows.filter(other=>other!==p&&other.text.match(/^\(?(\d{1,2})[.)]?\s+/)?.[1]===hit[2]&&
      other.text.slice(0,80).toLowerCase().includes(hit[1]!.toLowerCase()));
    if(definitions.length===1)include(p,definitions[0]!,"definition");
  }
  return links.length?links:undefined;
}

// Suggest contiguous source pairs for truncated commercial explanations.
// No automatic citation: the author must quote the relevant portions and
// the independent reviewer must still verify each assertion.
export function thesisLinks(pool:Passage[], sent:Map<string,Passage>, priority:string[]){
  // PDFs often wrap in the middle of a noun phrase. Link only prose that
  // continues a commercial condition, driver, definition or comparison.
  const joins=/\b(?:unless|except|when|despite|although|including|excluding|whereas|while|offset by|attributable to|due to|subject to|based on|provided that|assuming|compared with|partially|dependent|in exchange for|year.over.?)$|(?:仅当|除非|前提是|主要由于|主要来自|部分抵消|但不包括|包括|不包括|取决于)$/i;
  const continuation=/^(?:[a-z]|(?:ARR|MRR|FCF)\b|(?:19|20)\d\d\b|但不包括|前提是|仅当|除非|主要由于|部分抵消)/;
  const subject=/\b(?:subscription\w*|renew\w*|retention|contract\w*|expir\w*|orders?|customers?|recurring|sales|commitments?|charg\w*|usage|revenue\w*|growth|mix|margin\w*|costs?|delivery|deliveries|price\w*|collections?|payments?|cash flow|invoices?|going concern|financed|free membership|membership|churn|profitab\w*|adoption|non.recurring|excluding|ARR|MRR)\b|续约|付费|订阅|交付|回款|流失|订单|营收|毛利|客户|收入|合同|应收|经营现金/i;
  const exception=/\b(?:assuming|except|unless|negotiating|after the expir\w*|expires?|renewing|until|exclud\w*|includ\w*|subject to|dependent|provided that|only when|conditional|plans? to|partially offset|recognition|non.recurring|one.time|definition|calculated|attrition|driven by|due to|attributable to)\b|仅当|除非|不包括|取决于|抵消|主要由于|尚未/i;
  const skip=/^(?:[•●]|o\s)|(?:\(?[\d,]+\)?\s+){2,}\(?[\d,]+|per share attributable|forward.looking statements|safe harbor|unaudited consolidated/i;
  const candidates:{a:Passage;b:Passage;rank:number}[]=[];
  const focus=new Set(priority);
  for(let i=1;i<pool.length;i++){
    const a=pool[i-1]!,b=pool[i]!;
    if(!sent.has(a.ref)&&!sent.has(b.ref))continue;
    if(!adjacent(a,b) || !a.item.aiProcessingAllowed || !b.item.aiProcessingAllowed ||
       a.item.disabledAt || b.item.disabledAt || a.text.length<6 || b.text.length<6 ||
       a.text.length>300 || b.text.length>300 || /[.!?。！？]$/.test(a.text.trim()))continue;
    const left=a.text.trim(),right=b.text.trim();
    const sentence=left.split(/[。！？]|\.\s+/).at(-1)!+" "+right.split(/[。！？]|\.\s+/)[0]!;
    // Keep the customer noun with its count and a translated amount with
    // its own currency row. Each cited value still needs an explicit ref.
    const splitCount=/\d[\d,]*$/.test(left)&&countNoun.test(right);
    const translation=/(?:RMB|CNY|USD|EUR|GBP|US\$|人民币|[$£€¥])\s*\d[\d,.]*\s*(?:million|billion|thousand|千|百万|万|亿|十亿)?$/i.test(left)&&
      /^[（(]\s*(?:RMB|CNY|USD|EUR|GBP|US\$|人民币|[$£€¥])\s*\d/i.test(right);
    const split=splitCount||translation;
    if(skip.test(right)||skip.test(sentence.replace(/^[•●]\s*/,""))||
       (!split&&(!subject.test(sentence)||(!joins.test(left)&&!continuation.test(right)))))continue;
    const rank=Number(split)*10+Number(exception.test(sentence))*5+Number(focus.has(a.ref)||focus.has(b.ref))*3+
      Number(joins.test(left))*2+Number(sent.has(a.ref)&&sent.has(b.ref));
    candidates.push({a,b,rank});
  }
  const links:string[][]=[];
  let remaining=1800;
  for(const {a,b} of candidates.sort((x,y)=>y.rank-x.rank)){
    const extra=[a,b].filter(p=>!sent.has(p.ref));
    const cost=extra.reduce((n,p)=>n+p.text.length+p.item.materialTitle.length+100,0);
    if(cost>remaining||sent.size+extra.length>210)continue;
    for(const p of extra)sent.set(p.ref,p);
    remaining-=cost;links.push([a.ref,b.ref]);
    if(links.length===18)break;
  }
  return links.length?links:undefined;
}

// Both fragments have already passed verbatim checks. Only copy a bounded
// nonnumeric label into the business context, never an additional amount.
export function bindFragmentLabels(sources:Finding["sources"],sent:Map<string,Passage>,contexts:string[],claim:string){
  for(const [i,s] of sources.entries()){
    const p=sent.get(s.ref)!;
    if(!partOf.test(s.quote)||!p.text.trimEnd().endsWith(s.quote))continue;
    const next=sources.find(other=>{
      const q=sent.get(other.ref)!;
      return adjacent(p,q)&&q.text.trimStart().startsWith(other.quote)&&qualifier.test(other.quote);
    });
    if(next)contexts[i]+=" "+next.quote.match(qualifier)![0];
    else {
      const value=s.quote.match(partOf)![0].replaceAll(",","").match(/\d+(?:\.\d+)?/)?.[0];
      if(value&&claim.replaceAll(",","").match(/\d+(?:\.\d+)?/g)?.includes(value))return "missing_table_context";
    }
  }
  return null;
}
