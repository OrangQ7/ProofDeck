import type { Passage } from "./analyst-tools.js";

type Quote = {passage: Passage; quote: string};
type Period = {months?: number; year?: number; quarter?: number; cumulative?: boolean; current?: boolean};
const shipment = /\b(?:shipments?|shipped)\b|出货|发货/i;
const normalize = (s:string) => s.normalize("NFKC").replace(/(\d),(?=\d{3}(?!\d))/g,"$1").replace(/\s+/g," ").trim();
const pageKey = (p: Passage) => JSON.stringify([p.item.materialId,p.item.sourceVersionId,p.item.locationValue]);
const usable = (p: Passage) => p.item.locationType==="page" && p.item.blockIndex!=null && p.item.aiProcessingAllowed &&
  !p.item.disabledAt && !p.item.publicLead && p.item.storageAllowed!==false && p.item.evidenceType!=="analyst_note";

// A PDF may place the column headings several lines before a shipment count,
// or put the comparison year on the next line. Extra rows constrain the claim
// only. They must never authorize an additional quote or number.
export function shipmentContext(pool:Passage[], sent:Map<string,Passage>) {
  const wanted=new Map<string,Set<number>>();
  for (const p of sent.values()) {
    if (!usable(p) || !shipment.test(p.text)) continue;
    const key=pageKey(p), indices=wanted.get(key) ?? new Set<number>();
    for(let i=-10;i<=1;i++)indices.add(p.item.blockIndex!+i);
    wanted.set(key,indices);
  }
  if (!wanted.size) return sent;
  const context=new Map(sent);
  for(const p of pool) {
    if (usable(p) && !context.has(p.ref) && wanted.get(pageKey(p))?.has(p.item.blockIndex!)) context.set(p.ref,p);
  }
  return context;
}

const duration = /\b(three|six|nine|twelve|3|6|9|12)[ -]months?\b|([三六九]|十二|3|6|9|12)(?:个月|月(?:期|累计))|前([二三四234])个?季度?|上半年/gi;
const digits:Record<string,number>={一:1,二:2,三:3,四:4,六:6,九:9,十二:12,first:1,second:2,third:3,fourth:4,three:3,six:6,nine:9,twelve:12};
const numberOf = (s:string) => digits[s.toLowerCase()] ?? Number(s);
function durations(text:string){
  return Array.from(text.matchAll(duration),m=>m[3]?numberOf(m[3])*3:m[0]==="上半年"?6:numberOf(m[1]??m[2]!));
}
function period(text:string):Period {
  const q=[...text.matchAll(/\bQ([1-4])(?!\d)|\b(first|second|third|fourth) quarter\b|(?<![前\d])(?:第)?([一二三四1-4])季度?/gi)].at(-1);
  const quarter=q?numberOf(q[1]??q[2]??q[3]!):undefined;
  const year=Number([...text.matchAll(/(?<!\d)(?:19|20)\d{2}(?!\d)/g)].at(-1)?.[0])||undefined;
  const current=/本季|当季|\b(?:current|this) quarter\b/i.test(text);
  const cumulative=/累计|年初至今|\b(?:cumulative|year.to.date|ytd)\b/i.test(text);
  const months=durations(text).at(-1) ?? (!cumulative && (current || quarter || /\bquarter(?:ly)?\b|单季|季度/i.test(text)) ? 3 : undefined);
  return {months,year,quarter,cumulative,current};
}
function compatible(a:Period,b:Period){
  return !(a.months && b.months && a.months!==b.months || a.quarter && b.quarter && a.quarter!==b.quarter ||
    a.year && b.year && a.year!==b.year || a.months===3 && b.cumulative || a.cumulative && b.months===3);
}

function nearby(p:Passage,sent:Map<string,Passage>) {
  const lines = new Map<number,string>();
  if (usable(p)) {
    const key=pageKey(p);
    for(const row of sent.values()){
      if(!usable(row)||pageKey(row)!==key||row.offset>0)continue;
      const delta=row.item.blockIndex!-p.item.blockIndex!;
      if(delta>=-10 && delta<=1)lines.set(delta,normalize(row.text));
    }
  }
  return lines;
}

// Read three- and nine-month columns in printed order. No column order is
// assumed if a heading is absent, split ambiguously, or from another page.
function columns(lines:Map<number,string>,width:number):Period[] {
  let headers="";
  for(let i=-1;i>=-10;i--){
    const line=lines.get(i);
    if(line===undefined)break;
    if(shipment.test(line))continue;
    headers=line+" "+headers;
    const months=durations(line);
    if(months.length!==width)continue;
    const years=Array.from(headers.matchAll(/\b(?:19|20)\d\d\b/g),m=>Number(m[0]));
    const names="january february march april may june july august september october november december".split(" ");
    const ends=Array.from(headers.toLowerCase().matchAll(/\b[a-z]+\b/g),m=>names.indexOf(m[0])+1).filter(Boolean);
    return months.map((n,i)=>({months:n,year:years.length===width?years[i]:undefined,
      quarter:n===3 && ends.length===width && ends[i]!%3===0 ? ends[i]!/3 : undefined}));
  }
  return [];
}

const counts = /(?<![\dA-Za-z.])\d+(?!\d|\.\d|\s*%)/g;
function quantities(text:string) {
  return [...text.matchAll(counts)].filter(m=>!(/^(19|20)\d\d$/.test(m[0])&&!/^\s*(?:units?\b|台|件|套|颗)/i.test(text.slice(m.index!+m[0].length))));
}
function bounds(text:string,n:RegExpMatchArray) {
  const prefix=text.slice(0,n.index), after=text.slice(n.index!+n[0].length);
  const parts=prefix.replace(/(\b[a-z]+ \d\d?), (?=(?:19|20)\d\d\b)/gi,"$1 ").split(/[。;；!?！？]|\.\s/).at(-1)!.split(",");
  const lead=parts.at(-2)??"";
  const clause=(/(?:\bQ[1-4]|\bquarter|季度?|个月|(?:19|20)\d\d年?)$/i.test(lead.trimEnd()) ? lead+" " : "")+parts.at(-1)!;
  const suffix=after.split(/[。;；,!?！？]|\.\s/)[0]!;
  const prior=/(?:\bfrom|\bcompar(?:ed|ing) (?:with|to)|\bversus|\bvs\.?|去年同期|上年同期|上季|上季度)\s*$/i.test(clause);
  const tail=suffix.split(/\b(?:and|compared|versus|from)\b/i)[0]!;
  const timing=/^\s*(?:[a-z -]{0,32}\b(?:in|during|for|over)\b|[台件套颗]?(?:截至|于|为))/i.test(tail) ? tail : "";
  const original=period(prefix.split(/[。;；!?！？]|\.\s/).at(-1)!);
  const scope=period((prior?"":clause)+" "+timing);
  if(prior && /corresponding period|same (?:quarter|period)|去年同期|上年同期/i.test(clause+" "+timing)){
    scope.quarter ??=original.quarter;
    scope.months ??=original.months;
    if(original.year)scope.year ??=original.year-1;
  }
  return {scope,prior,original};
}

export function shipmentIssue(text:string, quotes:Quote[], sent:Map<string,Passage>):string|null {
  if(!shipment.test(text))return null;
  const claim=normalize(text);
  const requests=quantities(claim);
  if(!requests.length)return null;
  const values=new Map<string,{scope:Period;prior:boolean;original:Period;unknown?:boolean}[]>();
  for(const {passage:p,quote} of quotes){
    const raw=normalize(p.text), excerpt=normalize(quote), start=raw.indexOf(excerpt);
    if(start<0 || !shipment.test(raw))continue;
    const lines=nearby(p,sent), next=lines.get(1);
    const source=next && /\b(?:in|for|of)(?: the)?$/i.test(raw) ? raw+" "+next : raw;
    const nums=quantities(raw);
    const table=nums.length>1 && /(?:shipments?|出货量|发货量)\s*[:：]?(?:\s+\d+){2,}$/i.test(raw);
    const periods=table?columns(lines,nums.length):[];
    for(const [i,n] of nums.entries()){
      if(n.index!<start || n.index!+n[0].length>start+excerpt.length)continue;
      const options=values.get(n[0])??[];
      options.push(table ? {scope:periods[i]??{},prior:false,original:{},unknown:!periods[i]} : bounds(source,n));
      values.set(n[0],options);
    }
  }
  for(const n of requests){
    const options=values.get(n[0]);
    if(!options)continue;
    const {scope,prior}=bounds(claim,n);
    if(!scope.months&&!scope.quarter&&!scope.year&&!scope.cumulative&&!prior)continue;
    if(options.every(o=>o.unknown))return "financial_scope_unverified";
    if(!options.some(o=>{
      if(o.unknown || !compatible(scope,o.scope))return false;
      if(!o.prior || prior)return true;
      if(scope.current)return false;
      return !!o.scope.year || !scope.year || scope.year!==o.original.year || !scope.quarter || scope.quarter!==o.original.quarter;
    }))return "period_mismatch";
  }
  return null;
}
