import type { ReviewMode } from "./analyst-tools.js";
import { kinds } from "./analyst-validation.js";

const string = {type:"string"};
const object = (properties:Record<string,unknown>)=>({
  type:"object",properties,required:Object.keys(properties),additionalProperties:false
});
const array = (items:unknown,minItems:number,maxItems:number)=>({type:"array",items,minItems,maxItems});
const source = {anyOf:[object({whole:{type:"boolean",enum:[true]},ref:string}), object({quote:string,ref:string})]};

// Enforce the vocabulary of this mode, including on repairs. Never coerce
// a model's unknown section into a valid one, or infer a missing section.
export function analystFormat(mode:ReviewMode, phase:string, input:object){
  const data=input as {findings?:unknown[];allowCorrection?:boolean;retry?:{accepted?:unknown[];replace:{kind?:string}[]}};
  const deep=mode==="challenge"||mode==="thesis";
  const repairs=data.retry?.accepted?.length?data.retry.replace:undefined;
  const labels=kinds[mode];
  const requested=repairs?.map(r=>r.kind).filter((s):s is string=>!!s&&labels.includes(s));
  const finding=(limit:number)=>object({
    kind:{type:"string",enum:requested?.length&&requested.length===repairs?.length?[...new Set(requested)]:labels},
    analysis:string,verify:string,sources:array(source,mode==="crosscheck"?2:1,limit)
  });
  const count=repairs?.length ?? (deep?labels.length:undefined);
  const n=data.findings?.length??0;
  const review=phase==="review";
  const schema=review ? object({
    checks:array(object({
      index:{type:"integer",enum:Array.from({length:n},(_,i)=>i)},
      verdict:{type:"string",enum:["supported","unsupported","contradiction","missing_context"]},
      ...(data.allowCorrection?{replacement:{anyOf:[finding(8),{type:"null"}]}}:{})
    }),n,n),complete:{type:"boolean"}
  }) : object({findings:array(finding(mode==="thesis"?8:4),count??1,count??4)});
  return {type:"json_schema",json_schema:{name:"proofdeck_"+mode+"_"+phase,strict:true,schema}};
}

// Compact only the network representation. The local checker, citation drawer
// and trace retain real document names. Do not merge distinct document IDs.
type Excerpt={ref:string;file:string;location:unknown;type:string;text:string};
export function wireInput(input:object, versionFor:(ref:string)=>string) {
  const payload=input as {excerpts?:Excerpt[]};
  const all=payload.excerpts;
  if(!all || all.length<8)return input;
  const files=new Map<string,string>();
  const documents:Record<string,{title:string;type:string}>={};
  const excerpts=all.map(e=>{
    const key=JSON.stringify([versionFor(e.ref),e.file,e.type]);
    let id=files.get(key);
    if(!id){
      id="D"+(files.size+1);
      files.set(key,id);
      documents[id]={title:e.file,type:e.type};
    }
    return {ref:e.ref,file:id,location:e.location,text:e.text};
  });
  return {...input,documents,excerpts};
}
