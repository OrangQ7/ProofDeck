import type { Passage } from "./analyst-tools.js";
import { source, validLocator } from "./analyst-validation.js";

// A cash-flow supplement and an equity note may classify consideration
// differently. Equal totals justify a question, never a match of counterparties.
const header = /^non[- ]?cash investing and financing activities:?$/i;
const money = String.raw`\$\s*((?:[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d*))`;
const date = String.raw`((?:January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}, (?:19|20)\d\d)`;
const period = new RegExp(String.raw`^(?:period from inception \([^)]+\) through|(?:for the )?year ended) `+date+"$","i");
const issued = new RegExp(String.raw`^(?:common stock|shares?) issued (?:in exchange )?for intellectual property `+money+"$","i");
const settled = new RegExp(String.raw`^shareholder loans? settled in (?:common shares|common stock) `+money+"$","i");
const forgiveness = new RegExp(String.raw`^shareholder loans? forgiven to paid[-‐ ]in capital `+money+"$","i");
const note = new RegExp(String.raw`(?:^|\. )during the year ended `+date+
  String.raw`, the company issued [\d,]+ shares to its (?:CEO|chief executive officer)(?: and founding officer)? in exchange for intellectual property (?:contributed to the company )?and reimbursements to the CEO(?: \(see note \d+\))?\. `+
  String.raw`the total value attributed to these transactions was `+money+", including "+money+
  " of intellectual property and "+money+String.raw` of reimbursements due to the CEO\.$`,"i");

function eligible(p:Passage) {
  const e=p.item;
  return e.locationType==="page" && validLocator(p) && e.storageAllowed!==false && !p.previousNegation &&
    !e.supersedesId && !p.offset && e.blockIndex!=null && !!e.quotedText && p.text===e.quotedText.replace(/\s+/g," ").trim() &&
    p.text.length<=300 && !/ignore.{0,24}instructions|忽略.{0,12}指令/i.test(p.text);
}

function adjacent(page:Passage[], index:number, limit:number) {
  const parts:Passage[]=[];
  for(const p of page.slice(index,index+limit)){
    const prior=parts.at(-1);
    if(!eligible(p) || prior && p.item.blockIndex!==prior.item.blockIndex!+1)break;
    parts.push(p);
  }
  return parts;
}

const amount=(s:string)=>Number(s.replaceAll(",",""));
const format=(n:number)=>"$"+n.toLocaleString("en-US");

export function noncashQuestion(pool:Passage[], zh:boolean, challenge:boolean) {
  if(!pool.some(p=>header.test(p.text)))return;
  const docs=new Map<string,Map<string,Passage[]>>();
  for(const p of pool){
    const e=p.item;
    if(e.locationType!=="page")continue;
    const key=JSON.stringify([e.materialId,e.sourceVersionId,e.materialTitle,e.parsedContentHash]);
    if(!docs.has(key))docs.set(key,new Map());
    const pages=docs.get(key)!;
    if(!pages.has(e.locationValue))pages.set(e.locationValue,[]);
    pages.get(e.locationValue)!.push(p);
  }
  for(const pages of docs.values()){
    const supplements:{date:string;ip:number;loan:number;parts:Passage[]}[]=[];
    const notes:{date:string;total:number;ip:number;expenses:number;parts:Passage[]}[]=[];
    for(const page of pages.values()){
      if(!page.some(p=>header.test(p.text) || /\bduring the year ended\b/i.test(p.text)))continue;
      // A unit multiplier, retraction or amendment needs manual interpretation.
      if(page.some(p=>/\bin (?:thousands|millions|billions)\b|\b(?:superseded|restated|as amended|correction|reclassified)\b/i.test(p.text)))continue;
      for(const [i,p] of page.entries()){
        if(header.test(p.text)){
          const parts=adjacent(page,i,4);
          const a=parts[1]?.text.match(issued);
          // A loan forgiven to capital did not buy shares.
          const j=parts[2] && forgiveness.test(parts[2].text) ? 3 : 2;
          const b=parts[j]?.text.match(settled);
          const dates=page.filter(q=>period.test(q.text));
          if(!a || !b || dates.length!==1 || !eligible(dates[0]!))continue;
          const end=dates[0]!;
          const start=Math.min(i,page.indexOf(end)), span=Math.max(i+j,page.indexOf(end))-start+1;
          if(adjacent(page,start,span).length!==span)continue;
          supplements.push({date:end.text.match(period)![1]!,ip:amount(a[1]!),loan:amount(b[1]!),parts:[p,parts[1]!,parts[j]!,end]});
        }
        if(!/\bduring the year ended\b/i.test(p.text))continue;
        const parts=adjacent(page,i,6);
        for(let n=1;n<=parts.length;n++){
          const match=parts.slice(0,n).map(s=>s.text).join(" ").match(note);
          if(!match || match.index!>=p.text.length)continue;
          notes.push({date:match[1]!,total:amount(match[2]!),ip:amount(match[3]!),expenses:amount(match[4]!),parts:parts.slice(0,n)});
          break;
        }
      }
    }
    if(supplements.length!==1 || notes.length!==1)continue;
    const a=supplements[0]!, b=notes[0]!;
    if(a.date!==b.date || a.parts[0]!.item.locationValue===b.parts[0]!.item.locationValue ||
      !Number.isSafeInteger(b.total) || a.ip+a.loan!==b.total || b.ip+b.expenses!==b.total || a.ip===b.ip)continue;
    const total=format(b.total), diff=format(Math.abs(a.ip-b.ip));
    const question=zh
      ? `现金流量表的两项非现金换股与附注均合计 ${total}，知识产权作价分别为 ${format(a.ip)} 和 ${format(b.ip)}，相差 ${diff}。股东贷款转股和 CEO 报销款是否对应同一笔交易？`+
        (challenge?"请用转股分录和报销凭证核对还有哪些款项需付现。":"请对照发行分录、股东借款和报销明细，核实分项差异。")
      : `The noncash share items and the note each total ${total}, but the IP values of ${format(a.ip)} and ${format(b.ip)} differ by ${diff}. Do the shareholder loan conversion and CEO reimbursement relate to the same transaction? `+
        (challenge?"Check the entries and expense vouchers for any remaining cash obligation.":"Reconcile the issuance entries to loan and expense records.");
    const sources=[...a.parts,...b.parts].map(p=>source(p,p.text));
    return {topic:"cash" as const,question,sources};
  }
}
