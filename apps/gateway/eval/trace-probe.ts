/** Artificial responses exercise diagnostics only, never benchmark model quality. */
import type {ReviewMode} from "../src/modules/vc-screening/analyst-tools.js";

export function stageProbe(mode:ReviewMode,round:number,input:{
  excerpts:{file:string;text:string;ref:string}[];
  findings?:{index:number}[];
}){
  if(input.findings){
    const accept=mode==="ask";
    return {complete:accept,checks:input.findings.map(({index})=>({
      index,verdict:accept?"supported":"missing_context"
    }))};
  }
  if(mode==="thesis"&&round===1)return {tools:[{name:"search",query:"cash flow"}]};
  const choices=new Map<string,string>();
  for(const row of input.excerpts){
    if(!choices.has(row.file)&&row.text.length>=10&&row.text.length<=155)choices.set(row.file,row.ref);
  }
  const sources=Array.from(choices.values(),ref=>({ref,whole:true})).slice(0,mode==="crosscheck"?2:1);
  const statement={kind:"answer",analysis:"核验样例，需查阅原始披露。",verify:"核对原始公告。",sources};
  if(mode==="ask")return {findings:[round===1?{...statement,analysis:"金额为 998877665544 元。"}:statement]};
  if(mode==="crosscheck")return {findings:[{...statement,kind:"consistent"}]};
  if(mode==="challenge")return {findings:[{...statement,kind:"unsupported_section"},{...statement,kind:""}]};
  return {findings:[{...statement,kind:"thesis",sources:[{ref:"E999999",whole:true}]}]};
}
