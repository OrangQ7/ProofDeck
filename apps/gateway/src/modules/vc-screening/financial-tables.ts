import type { Passage as AnalystPassage } from "./analyst-tools.js";
import { source, type StatementPassage as Passage } from "./source-reference.js";

// A column is bound to the original header, including duplicate dates for
// translated columns. No annualisation, currency conversion or sign inference.
type Currency = "USD"|"CNY"|"HKD"|"GBP"|"EUR"|"CAD"|"AUD";
type Column = { period:string; fiscalYear?:string; fiscalQuarter?:number; currency:Currency; currencyBasis:"explicit"|"context"; scale:number };
export type FinancialRow = {
  label:string; section:string; basis:"GAAP"|"non-GAAP"|"reported"|"adjustment";
  // Margin rows share period labels, with percentages in values and no money in amounts.
  marginValues?:boolean; changePoints?:number; quarterChangePoints?:number;
  changePercent?:number; quarterChangePercent?:number;
  columns:Column[]; values:(number|null)[]; amounts:(number|null)[];
  refs:string[]; headingRefs:string[]; title:string; page:string;
};
type Reason = "missing_unit"|"uncertain_currency"|"uncertain_period"|"uncertain_columns"|"unbalanced"|"uncertain_value";
type Flag = {kind:"statement"|"proceeds";reason:Reason;sources:ReturnType<typeof source>[]};
const currencyTags:Record<string,Currency> = {USD:"USD","US$":"USD",RMB:"CNY",CNY:"CNY",HKD:"HKD","HK$":"HKD",GBP:"GBP","£":"GBP",EUR:"EUR","€":"EUR",CAD:"CAD","CA$":"CAD",AUD:"AUD","AU$":"AUD"};
const datePattern = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(20\d\d|19\d\d)\b/gi;
const monthNames = "january february march april may june july august september october november december".split(" ");
const widths:Record<string,number> = {three:3,six:6,nine:9,twelve:12,quarter:3,year:12};
const iso=(dt:Date)=>dt.toISOString().slice(0,10);
function date(month:string,day:string,year:string){
  const m=monthNames.indexOf(month.toLowerCase()), t=new Date(Date.UTC(+year,m,+day));
  return m<0 || t.getUTCMonth()!==m || t.getUTCDate()!==+day ? null : t;
}
function range(t:Date|null,width:number) {
  if(!t) return "";
  if(!width) return iso(t);
  // Avoid silently treating a non-calendar fiscal week as a calendar month.
  if(t.getUTCDate()!==new Date(Date.UTC(t.getUTCFullYear(),t.getUTCMonth()+1,0)).getUTCDate()) return "";
  return iso(new Date(Date.UTC(t.getUTCFullYear(),t.getUTCMonth()+1-width,1)))+"/"+iso(t);
}
const timeHeader=/\b(three|six|nine|twelve|quarter|year)(?: months?)? ended\b/gi;
function periods(text:string) {
  const groups=[...text.matchAll(timeHeader)];
  const dates=[...text.matchAll(datePattern)];
  const duration=(i:number)=>widths[groups[i]?.[1]?.toLowerCase()??""]??0;
  if(!groups.length || (groups.length===1 && dates.length>1)){
    return dates.map(m=>range(date(m[1]!,m[2]!,m[3]!),duration(0)));
  }
  const years=text.match(/\b(?:19|20)\d{2}\b/g)??[];
  if(!years.length || years.length%groups.length) return [];
  const span=years.length/groups.length;
  const ends=groups.map((m,i)=>text.slice(m.index!+m[0].length,groups[i+1]?.index)
    .match(/^\s*([A-Za-z]+)\s+(\d{1,2})\b/));
  return years.map((y,i)=>{
    const ix=Math.floor(i/span), end=ends[ix];
    return end ? range(date(end[1]!,end[2]!,y),duration(ix)) : "";
  });
}
const amountPattern=/(?:^|\s)((?:(?:US|HK|CA|AU)?\$|[£€])?\s*(?:\((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\)|[−+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|[‐—–-])\$?)$/;
export function monetaryRow(input:string){
  let rest=input.trim();
  if(!rest || rest.length>440 || /%\s*$/.test(rest)) return;
  const values:(number|null)[]=[], tags:string[]=[];
  while(values.length<12){
    const m=rest.match(amountPattern);
    if(!m) break;
    const tag=m[1]!.match(/(?:US|HK|CA|AU)?\$|[£€]/)?.[0]??"";
    const token=m[1]!.replace(/(?:US|HK|CA|AU)?\$|[£€\s,]/g,"").replace(/^−/,"-");
    const value=/^[‐—–-]$/.test(token) ? null : Number(token.replace(/^\((.*)\)$/,"-$1"));
    if(value!=null && (!Number.isFinite(value)||Math.abs(value)>Number.MAX_SAFE_INTEGER)) return;
    values.unshift(value); tags.unshift(tag);
    rest=rest.slice(0,m.index).trim();
  }
  if(values.length) return {label:rest,values,tags};
}
const unit=/\bin (thousands|millions|billions|units)\b/i;
const units:Record<string,number>={thousands:1e3,millions:1e6,billions:1e9,units:1};
const currencyLine=/^(?:(?:RMB|US\$|USD|CNY|HKD|HK\$|GBP|EUR|CAD|AUD|CA\$|AU\$|£|€)\s*)+$/;
const begins=/^(?:\(?unaudited\)?\s+)?(?:for (?:the )?)?(?:(three|six|nine|twelve) months?|quarter|year) ended\b|^as of$/i;
const headingPart=/^(?:(?:January|February|March|April|May|June|July|August|September|October|November|December|\d{1,2},|(?:19|20)\d\d)\s*)+$/i;
const excluded=/(?:margin|percentage|per (?:share|ADS|ordinary|common)|number of shares|shares (?:outstanding|used)|weighted.average|diluted|^basic$|^shares?$|^total shares|%|^ratio|shares issued and outstanding)/i;
const keyMoney=/cash|revenue|income|loss|profit|sales|expenses?|repurchased|refund|compensation|proceeds|assets|liabilities|adjustments?|taxes|development|charges|earnings|depreciation|amortization|debt|receivables?|securities/i;
function relatedRevenue(a:string,b:string){
  return /^(?:total |net )?revenues?\s+\(including\b[^()]*\brelated part(?:y|ies)\b[^()]*$/i.test(a)
    && /^for (?:the )?(?:three|six|nine|twelve) months ended .+respectively\)$/i.test(b);
}
function lineBreak(a:string,b:string){
  return !!a && !/[:%]$/.test(a) && !monetaryRow(a) && !unit.test(a) && !headingPart.test(a) &&
    !currencyLine.test(a) && !begins.test(a) && (/(?:\b(?:of|to|the|or|on|in|and|as|at|for|related|operating|deferred|liabilities|from|net|noncontrolling|equity|purchase|with|cash|a|an|development|including)|[,(-])$/i.test(a) ||
    /^(?:Inc|Ltd|Corp)\.$/.test(b) || /^(?:of |expenses?|compensation|employer|matters|interest|restricted|capitalized|awards|stock options|plan|formation|for |losses|costs|investments|liabilities|activities)\b/.test(b));
}
function fullUnits(value:number|null,scale:number){
  if(value===null) return null;
  const scaled=value*scale;
  if(!Number.isFinite(scaled)||Math.abs(scaled)>Number.MAX_SAFE_INTEGER) return null;
  return Number(scaled.toFixed(6));
}
function offeringIssues(rows:Passage[],flags:Flag[]){
  for(const [i,p] of rows.entries()){
    if(!/^Net proceeds\s/i.test(p.text)) continue;
    const end=rows.slice(i+1,i+14).findIndex(v=>/^Total use[s]? of (?:net )?proceeds\s/i.test(v.text));
    if(end<0) continue;
    const q=rows[i+1+end]!, left=monetaryRow(p.text), right=monetaryRow(q.text);
    if(!left||!right||left.label.toLowerCase()!=="net proceeds"||!/^total uses? of (?:net )?proceeds$/i.test(right.label)) continue;
    const ambiguous=left.values.length!==right.values.length || left.tags.some((t,j)=>t!==right.tags[j])
      || left.values.includes(null) || right.values.includes(null);
    if(ambiguous || left.values.some((v,j)=>v!==right.values[j])) flags.push({
      kind:"proceeds",reason:ambiguous?"uncertain_columns":"unbalanced",sources:[source(p,p.text),source(q,q.text)]});
  }
}

function marketQuotes(rows:Passage[],facts:FinancialRow[]){
  for(const [i,p] of rows.entries()){
    const price=p.text.match(/^(?:[:：]\s*)?(HK\$|US\$|USD|RMB|CNY|GBP|EUR|£|€)\s*(\d+(?:\.\d+)?)\s+per\s+((?:Class [A-Z] )?(?:ordinary share|ADS))\b/i);
    if(!price) continue;
    const scope=[p], tag=currencyTags[price[1]!.toUpperCase()];
    if(!tag) continue;
    const next=rows[i+1];
    if(next&&!datePattern.test(p.text)&&!/^(?:[:：]\s*)?(?:US\$|HK\$|£|€|\$)/i.test(next.text))scope.push(next);
    datePattern.lastIndex=0;
    const dates=[...scope.map(s=>s.text).join(" ").matchAll(datePattern)];
    if(dates.length!==1) continue;
    const d=dates[0]!, t=date(d[1]!,d[2]!,d[3]!);
    if(!t||!Number.isFinite(Number(price[2])))continue;
    facts.push({label:price[3]!,section:"market prices",basis:"reported",title:p.item.materialTitle,page:p.item.locationValue,
      columns:[{period:iso(t),currency:tag,currencyBasis:"explicit",scale:1}],values:[Number(price[2])],amounts:[Number(price[2])],
      refs:scope.map(s=>s.ref),headingRefs:[]});
  }
}
// Quarterly highlights often append one YoY comparison, or YoY and QoQ,
// to a row of amounts. Only the monetary cells inherit the currency and scale.
function printedRate(token:string, suffix:"%"|"pts") {
  if(/^(?:N\/A|\/)$/i.test(token))return null;
  if(!token.toLowerCase().endsWith(suffix))return;
  const raw=token.slice(0,-suffix.length).replace(/^−/,"-");
  const signed=raw.replace(/^\((.+)\)$/,"-$1");
  if(!/^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(signed))return;
  const value=Number(signed.replaceAll(",",""));
  if(Number.isFinite(value)&&Math.abs(value)<=Number.MAX_SAFE_INTEGER)return value;
}
export function compactRow(text:string) {
  if(text.length>440)return;
  const margin=text.match(/^((?:Vehicle|Gross|Operating) margin)\s+(.*)$/i);
  const tokens=(margin?.[2]??text).trim().split(/\s+/);
  const changes:(number|null)[]=[];
  while(tokens.length&&changes.length<2){
    const value=printedRate(tokens.at(-1)!,margin?"pts":"%");
    if(value===undefined)break;
    changes.unshift(value);
    tokens.pop();
  }
  if(!changes.length)return;
  if(margin){
    const values:(number|null)[]=[];
    for(const token of tokens){
      const value=printedRate(token,"%");
      if(value===undefined)return;
      values.push(value);
    }
    return {label:margin[1]!,values,tags:[],changes,margin:true};
  }
  const line=monetaryRow(tokens.join(" "));
  if(!line?.label || excluded.test(line.label) || (!keyMoney.test(line.label)&&!/^activities$/i.test(line.label)))return;
  return {...line,changes,margin:false};
}

function compactTables(rows:Passage[],gaap:boolean,facts:FinancialRow[],issue:(reason:Reason,ps:Passage[])=>void) {
  for(const [i,head] of rows.entries()){
    const short=/^Q[1-4]\s+\d{4}\b.*%\s*Change\d*$/i.test(head.text);
    const split=/^(?:For (?:the )?)?Three Months Ended\s+%\s*Change\d*$/i.test(head.text);
    if(!short&&!split)continue;
    const heading=rows[i-2], unitLine=rows[i-1];
    const headers:Passage[]=[];
    if(heading&&/^(?:Key )?Financial (?:Highlights|Results)\b/i.test(heading.text))headers.push(heading);
    if(unitLine)headers.push(unitLine);
    headers.push(head);
    const unitMatch=unitLine?.text.match(/^\(?in\s+(?:(RMB|CNY|USD|US\$|HKD|HK\$|GBP|EUR|AUD|CAD)\s+)?(millions|thousands|billions)(?:,\s*except (?:for )?[^()\d]+)?\)?$/i);
    const scale=units[unitMatch?.[2]?.toLowerCase()??""];
    const tag=currencyTags[unitMatch?.[1]?.toUpperCase()??""];
    let currency=tag, end=i+1;
    let periodsFound:string[]=[], adjacent=false;
    if(short){
      const matches=[...head.text.matchAll(/\bQ([1-4])\s+((?:19|20)\d\d)\b/gi)];
      if(matches.length===2 && /^Q[1-4]\s+\d{4}\s+Q[1-4]\s+\d{4}\s+%\s*Change\d*$/i.test(head.text)
        && !/\bfiscal\b/i.test(heading?.text??"")){
        const indices=matches.map(m=>4*Number(m[2])+Number(m[1]));
        const distance=Math.abs(indices[0]!-indices[1]!);
        adjacent=distance===1;
        if(adjacent||distance===4)periodsFound=matches.map(m=>range(new Date(Date.UTC(Number(m[2]),3*Number(m[1]),0)),3));
      }
    }else{
      while(end<rows.length&&end<=i+12){
        const p=rows[end]!;
        if(!headingPart.test(p.text)&&!currencyLine.test(p.text)&&!/\bYoY\s+QoQ$/i.test(p.text))break;
        headers.push(p);end++;
        if(currencyLine.test(p.text))break;
      }
      const tags=rows[end-1]!.text.split(/\s+/).map(t=>currencyTags[t]);
      if(tags.length!==3||!tags[0]||tags.some(t=>t!==tags[0])||tag&&tag!==tags[0]){
        issue("uncertain_currency",headers);continue;
      }
      currency=tags[0];
      const dates=rows.slice(i+1,end-1).map(p=>p.text).join(" ");
      if(dates.replace(datePattern,"").trim().toLowerCase()==="yoy qoq"){
        periodsFound=periods("Three Months Ended "+dates);
      }
    }
    if(!scale){issue("missing_unit",headers);continue;}
    if(!currency){issue("uncertain_currency",headers);continue;}
    if(periodsFound.length!==(short?2:3)||periodsFound.includes("")||new Set(periodsFound).size!==periodsFound.length){
      issue("uncertain_period",headers);continue;
    }
    const columns:Column[]=periodsFound.map(period=>({period,scale,currency:currency!,currencyBasis:"explicit"}));
    const headingRefs=headers.map(h=>h.ref);
    for(let j=end;j<rows.length;j++){
      const p=rows[j]!;
      if(!/(?:%|pts|N\/A|\/)$/i.test(p.text)){
        if(/(?:per ADS|attributable to|operating)$/i.test(p.text))continue;
        break;
      }
      const prior=rows[j-1];
      const wrap=prior&&j>end&&/\boperating$/i.test(prior.text)&&/^activities\b/i.test(p.text);
      const item=compactRow(wrap?prior.text+" "+p.text:p.text);
      if(!item)continue;
      if(/^activities$/i.test(item.label)){issue("uncertain_columns",[p,...headers]);continue;}
      if(item.values.length!==columns.length||item.changes.length!==columns.length-1||/\d$/.test(item.label)){
        issue("uncertain_columns",[p,...headers]);continue;
      }
      if(item.tags.some(t=>t&&!(t==="$"&&currency==="USD")&&currencyTags[t]!==currency)){
        issue("uncertain_currency",[p,...headers]);continue;
      }
      const amounts=item.values.map(v=>item.margin ? null : fullUnits(v,scale));
      if(!item.margin&&amounts.some((v,k)=>v===null&&item.values[k]!==null)){issue("uncertain_value",[p]);continue;}
      const yoy=adjacent?undefined:item.changes[0]??undefined;
      const qoq=item.changes[adjacent?0:1]??undefined;
      const non=/\bnon[- ]?gaap(?:\d+)?\b|^adjusted\b/i.test(item.label);
      facts.push({title:p.item.materialTitle,page:p.item.locationValue,section:headers[0]!.text,
        label:item.label,columns,values:item.values,amounts,headingRefs,
        basis:non?"non-GAAP":gaap?"GAAP":"reported",refs:wrap?[prior.ref,p.ref]:[p.ref],
        ...(item.margin ? {marginValues:true,changePoints:yoy,quarterChangePoints:qoq}
          : {changePercent:yoy,quarterChangePercent:qoq})});
    }
  }
}

function financialPage(rows:Passage[],prev:Passage[],usdContext:Passage|undefined,gaap:boolean,verified:Set<string>,facts:FinancialRow[],flags:Flag[]){
  const title=rows[0]!.item.materialTitle, page=rows[0]!.item.locationValue;
  offeringIssues(rows,flags);
  marketQuotes(rows,facts);
  const issue=(reason:Reason,ps:Passage[])=>{
    const first=ps[0]!;
    if(!flags.some(f=>f.kind==="statement"&&f.reason===reason&&f.sources[0]?.evidenceId===first.item.id))
      flags.push({kind:"statement",reason,sources:ps.slice(0,5).map(p=>source(p,p.text))});
  };
  compactTables(rows,gaap,facts,issue);
  const sheet=rows.some(p=>/\bbalance sheets?\b/i.test(p.text)&&p.text.length<100);
  const fromInception=rows.find(p=>/^Period from inception \(.+\) through/i.test(p.text));
  const dates=fromInception ? [...fromInception.text.matchAll(datePattern)] : [];
  const inception=dates.map(m=>date(m[1]!,m[2]!,m[3]!)).filter((t):t is Date=>t!==null);
  const single=!!fromInception&&inception.length===2 && +inception[0]!<=+inception[1]!;
  const simpleSheet=sheet&&rows.some(p=>/^Balance Sheet$/i.test(p.text))&&rows.some(p=>/^\(unaudited\)$/i.test(p.text));
  let start=rows.findIndex(p=>begins.test(p.text) || (sheet && headingPart.test(p.text)));
  if(single) start=0;
  if(start<0) return;
  const headers:Passage[]=[], prefix=rows.slice(0,start);
  let end=start+1;
  while(end<rows.length && (headingPart.test(rows[end]!.text)||currencyLine.test(rows[end]!.text)))end++;
  headers.push(...rows.slice(start,end));
  if(single&&fromInception) headers.push(fromInception);
  let unitRow=prefix.findLast(p=>unit.test(p.text));
  // The previous page may be a heading alone. A populated page is never a header.
  if(!unitRow&&prev.length>0&&prev.length<=5&&start===0&&prev.some(p=>/reconcil.+gaap|gaap.+reconcil/i.test(p.text))
      &&!prev.some(p=>monetaryRow(p.text)||/\d/.test(p.text)))unitRow=prev.find(p=>unit.test(p.text));
  const size=unitRow?.text.match(unit)?.[1]?.toLowerCase();
  const conflictingScale=new Set(prefix.flatMap(p=>[...p.text.matchAll(/\bin (thousands|millions|billions|units)\b/gi)].map(m=>m[1]!.toLowerCase()))).size>1;
  const scale=conflictingScale ? undefined : size ? units[size] : single||simpleSheet ? 1 : undefined;
  const periodsFound=single ? [iso(inception[0]!)+"/"+iso(inception[1]!)] : periods(headers.map(p=>p.text).join(" "));
  const tags=headers.filter(p=>currencyLine.test(p.text)).flatMap(p=>p.text.split(/\s+/).map(s=>currencyTags[s]));
  // A translated column may share one period header with the reported column.
  // Require the repeated reporting currency and a single trailing translation.
  if(tags.length===periodsFound.length+1 && periodsFound.length>=2 && new Set(tags.slice(0,-1)).size===1 &&
    tags.at(-1)!==tags[0] && new Set(periodsFound).size===periodsFound.length)periodsFound.push(periodsFound.at(-1)!);
  if(unitRow) headers.unshift(unitRow);
  if(!rows.slice(end).some((p,i,body)=>{
    const item=monetaryRow(p.text);
    return item && (keyMoney.test(p.text)&&!excluded.test(p.text) || i>0&&relatedRevenue(body[i-1]!.text,item.label));
  }))return;
  if(!scale){issue("missing_unit",headers);return;}
  if(!periodsFound.length||periodsFound.some(p=>!p)){issue("uncertain_period",headers);return;}
  if(tags.length&&tags.length!==periodsFound.length){issue("uncertain_columns",headers);return;}
  const notation=unitRow?.text.match(/\b(USD|CNY|HKD|RMB|GBP|EUR|AUD|CAD|US\$|HK\$)(?=\W|$)/i)?.[1]?.toUpperCase();
  const defaultTag=notation?currencyTags[notation]:undefined;
  if(defaultTag && tags.length && tags.some(t=>t!==defaultTag)){issue("uncertain_currency",headers);return;}
  let context=false;
  if(!tags.length){
    const printed=rows.slice(end).map(p=>monetaryRow(p.text)).filter(Boolean).flatMap(r=>r!.tags.filter(Boolean));
    const choices=new Set(printed);
    if(defaultTag) tags.push(...periodsFound.map(()=>defaultTag));
    else if(choices.size===1&&currencyTags[printed[0]!])tags.push(...periodsFound.map(()=>currencyTags[printed[0]!]!));
    else if(usdContext&&choices.size===1&&printed[0]==="$"){
      context=true;headers.push(usdContext);
      tags.push(...periodsFound.map(()=>"USD" as const));
    }
    else {issue("uncertain_currency",headers);return;}
  }
  if(tags.some(t=>!t)){issue("uncertain_currency",headers);return;}
  const columns:Column[]=periodsFound.map((period,j)=>({period,scale,currency:tags[j]!,currencyBasis:context?"context":"explicit"}));
  if(new Set(columns.map(c=>c.period+c.currency)).size<columns.length){issue("uncertain_columns",headers);return;}
  let section="", sectionRefs:string[]=[], adjusting=false;
  const isBridge=headers.concat(prefix).some(p=>/reconcil.+gaap|gaap.+reconcil|adjusted free cash flow/i.test(p.text));
  for(let i=end;i<rows.length;i++){
    const p=rows[i]!;
    if((begins.test(p.text)&&!/\brespectively\b/i.test(p.text))||unit.test(p.text)||currencyLine.test(p.text))break;
    if(/^[^$0-9]{2,90}:$/.test(p.text)){section=p.text.slice(0,-1);sectionRefs=[p.ref];adjusting=false;continue;}
    const item=monetaryRow(p.text);
    if(!item)continue;
    const parts=[p];
    let label=item.label;
    for(let j=i-1;j>=end&&j>=i-2;j--){
      const line=rows[j]!.text;
      // Embedded related-party amounts belong to the note. Only the cells
      // following the closing parenthesis form the comparative series.
      const related = j===i-1 && relatedRevenue(line,label);
      if(!related&&!lineBreak(line,label))break;
      parts.unshift(rows[j]!); label=line+" "+label;
    }
    if(!label||excluded.test(label)||/^\(?\d+\)?$/.test(label)||label.length>260||/^\W+$/.test(label)) continue;
    if(item.values.length!==columns.length||/(?:[,\d]|\d\.|[−–-])$/.test(label)){
      if(keyMoney.test(label))issue("uncertain_columns",[p,...headers]);continue;
    }
    if(item.tags.some((t,j)=>t&&!(t==="$"&&columns[j]!.currency==="USD")&&currencyTags[t]!==columns[j]!.currency)){
      issue("uncertain_currency",[p,...headers]);continue;
    }
    const non=/\bnon[- ]?gaap\b|^adjusted free cash flow/i.test(label);
    const base=!non&&(/\bgaap\b/i.test(label)||isBridge&&/^(?:net (?:income|loss)|income from operations|loss from operations|cost of sales|research and development expenses|selling, general)/i.test(label));
    if(base){section=label;sectionRefs=parts.map(r=>r.ref);adjusting=isBridge;}
    const basis=non?"non-GAAP":base?"GAAP":adjusting?"adjustment":gaap?"GAAP":"reported";
    if(non)adjusting=false;
    // A printed dash contributes zero only in an independently balanced bridge.
    const values=item.values.map(v=>v===null&&verified.has(p.item.id)?0:v);
    const amounts=values.map(v=>fullUnits(v,scale));
    if(amounts.some((v,j)=>v===null&&values[j]!==null)){issue("uncertain_value",[p]);continue;}
    if(amounts.every(v=>v===null))continue;
    facts.push({label,section,basis,columns,values,amounts,refs:parts.map(r=>r.ref),headingRefs:[...new Set([...headers.map(r=>r.ref), ...sectionRefs])],title,page});
  }
}

export function normalizeFinancialTables(pool:AnalystPassage[],verified=new Set<string>()){
  return readStatementPages(pool.filter(({item:e})=>e.aiProcessingAllowed && !e.locatorMetadata?.aiTranscribed && !e.publicLead && !e.disabledAt),verified);
}

// Offline claims share the same page parser. The caller supplies only active local text.
export function readStatementPages(pool:Passage[],verified=new Set<string>(),include?:Set<string>){
  const docs=new Map<string,Map<number,Passage[]>>(), facts:FinancialRow[]=[], flags:Flag[]=[];
  for(const p of pool){
    const e=p.item;
    if(e.locationType!=="page"||!e.sourceVersionId||!/^[1-9]\d*$/.test(e.locationValue))continue;
    const id=JSON.stringify([e.materialId,e.sourceVersionId]);
    if(!docs.has(id))docs.set(id,new Map());
    const pages=docs.get(id)!,page=Number(e.locationValue);
    if(!pages.has(page))pages.set(page,[]);
    pages.get(page)!.push(p);
  }
  for(const pages of docs.values()){
    const document=[...pages.values()].flat();
    const gaap=document.some(p=>/\bGAAP\b/i.test(p.text))&&!document.some(p=>/\bIFRS\b/i.test(p.text));
    // A bare $ does not on its own establish the issuer's reporting currency.
    // Keep the corroborating context and mark it as an inference, not an FX input.
    const domestic=document.find(p=>/Delaware corporation|Regulation CF|(?:NASDAQ|NYSE)\s*:\s*[\w.-]+/i.test(p.text));
    const usdContext=domestic&&(!/NASDAQ|NYSE/i.test(domestic.text)||gaap)
      &&!document.some(p=>/\b(?:CAD|CNY|RMB|AUD|HKD|NZD|SGD|EUR|GBP)\b|(?:HK|CA|AU|NZ|S)\$|Canadian dollars?|Australian dollars?/i.test(p.text))?domestic:undefined;
    for(const [page,rows] of pages)if(!include || include.has(rows[0]!.ref)) financialPage(rows,pages.get(page-1)??[],usdContext,gaap,verified,facts,flags);
  }
  if(!include) linkExpenseStatements(docs,facts,flags);
  return {facts,flags};
}

// A narrative stating only the month of incorporation cannot establish the
// exact inception date. Require one other statement for the same issuer,
// with the same end date and an explicit inception header. Preserve both.
function linkExpenseStatements(docs:Map<string,Map<number,Passage[]>>,facts:FinancialRow[],flags:Flag[]){
  if(docs.size<2)return;
  const all=[...docs.values()].map(pages=>[...pages.values()].flat());
  const issuer=(doc:Passage[])=>doc.map(p=>p.text.match(/^([a-z][\w& .-]{1,45}?),?\s+(?:Inc\.?|Corporation|Ltd\.?)(?:\s*\(|$)/i)?.[1])
    .find(Boolean)?.trim().toLowerCase();
  const names=all.map(issuer);
  for(const [idx,doc] of all.entries()){
    if(!names[idx])continue;
    for(const [i,p] of doc.entries()){
      if(!/\bfrom (?:its )?inception to\b/i.test(p.text))continue;
      const parts=doc.slice(i,i+2).filter(q=>p.item.locationValue===q.item.locationValue);
      const sentence=parts.map(q=>q.text).join(" ");
      const m=sentence.match(/incorporated in ([a-z]+) (\d{4}),? and from (?:its )?inception to ([a-z]+) (\d{1,2}), (\d{4}),? (?:it )?(?:expended|spent) (US\$|\$)(\d{1,3}(?:,\d{3})+|\d+)(?: for| on) operating expenses\b/i);
      if(!m)continue;
      const until=date(m[3]!,m[4]!,m[5]!),month=date(m[1]!,"1",m[2]!);
      if(!until||!month)continue;
      const peers=new Set(all.flatMap((other,j)=>j!==idx&&names[j]===names[idx]?other.map(q=>q.ref):[]));
      const statements=facts.filter(f=>peers.has(f.refs[0]!)&&/^total operating expenses$/i.test(f.label)&&f.columns.length===1
        &&f.columns[0]!.currency==="USD" && f.columns[0]!.period.startsWith(iso(month).slice(0,7)) && f.columns[0]!.period.endsWith("/"+iso(until)));
      if(statements.length!==1)continue;
      const target=statements[0]!, value=Number(m[7]!.replaceAll(",",""));
      if(!Number.isSafeInteger(value))continue;
      if(value!==target.amounts[0]){
        const cited=all.flat().filter(q=>target.refs.includes(q.ref));
        flags.push({kind:"statement",reason:"unbalanced",sources:parts.concat(cited).map(q=>source(q,q.text))});
        continue;
      }
      facts.push({title:p.item.materialTitle,page:p.item.locationValue,section:"financial condition",basis:"reported",
        label:"operating expenses since inception",columns:[{...target.columns[0]!,scale:1}],values:[value],amounts:[value],
        refs:parts.map(q=>q.ref),headingRefs:[...target.headingRefs,...target.refs]});
    }
  }
}
