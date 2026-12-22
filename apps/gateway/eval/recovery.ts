/** Read-only. Never infers zero cost from a missing response or authorizes a retry. */
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {inspectJournal} from "./sol-budget.js";
import {VC_OPENAI_MODEL} from "../src/modules/vc-screening/openai-model.js";

const allowed=/^(?:GitLab|Hesai|Hugy|CrowdStrike|Li-Auto)-(?:ask|challenge|crosscheck|thesis)$/;
const valid=(condition:unknown)=>{if(!condition)throw Error("Inconsistent records")};
type Step={key:string;phase:string;round:number;state:"unknown"|"settled"|"blocked";holdMicros:number;costMicros:number|null};
const usd=(value:number)=>"$"+(value/1e6).toFixed(6);
export function recoveryCheck(dir:string){
  const base={canAutoRetry:false,estimateOnly:true};
  try{
    const path=join(dir,"budget.jsonl");
    const bytes=readFileSync(path,"utf8");
    const journal=inspectJournal(path);
    valid(journal.stop!=="invalid_journal"&&bytes===readFileSync(path,"utf8"));
    const records=bytes.trim().split(/\r?\n/).slice(1).map(s=>JSON.parse(s));
    const steps:Step[]=[];
    const seen=new Set<string>();
    let last:Step|undefined;
    for(const row of records){
      valid(allowed.test(row.key)&&typeof row.key==="string");
      if(row.event==="reserved"||row.event==="blocked"){
        const n=last?.key===row.key?last!.round+1:1;
        valid(n<=3&&(n>1||!seen.has(row.key)));
        seen.add(row.key);
        // The first budget journal format recorded no phase for a pre-send block.
        const phase=row.event==="blocked"&&row.phase===undefined?"unrecorded":row.phase;
        valid(phase==="unrecorded"&&row.event==="blocked"||
          row.round===n&&/^[a-f0-9]{64}$/.test(row.digest)&&
          (n===1?phase==="initial":n===2?["lookup","repair","review"].includes(phase):phase==="review"));
        last={key:row.key,round:n,phase,holdMicros:row.hold,
          state:row.event==="blocked"?"blocked":"unknown",costMicros:row.event==="blocked"?0:null};
        steps.push(last);
      }else if(row.event==="settled"){
        valid(last?.key===row.key);
        last!.state="settled";
        last!.costMicros=row.cost;
      }else valid(row.event==="unresolved"&&last?.key===row.key);
    }
    let incomplete=true;
    let statusReason:string|null=null;
    try{
      const status=JSON.parse(readFileSync(join(dir,"status.json"),"utf8"));
      if(status.model===VC_OPENAI_MODEL&&status.budget?.estimatedMicros===journal.estimatedMicros&&
        status.budget?.limitMicros===journal.limitMicros&&status.budget?.requests===journal.requests&&
        (status.budget.stop??null)===journal.stop&&status.inFlight===null&&(status.done||status.stop)){
        incomplete=false;
        statusReason=typeof status.stop==="string"&&/^(?:http_\d{3}|dns_error|timeout|auth_error|limit_error|budget_exhausted|incomplete_receipt|provider_error|request_error|unresolved_receipt)$/.test(status.stop)?status.stop:null;
      }
    }catch{/* Recovery from a journal must work even after a crash before the status write. */}
    const needsReconciliation=incomplete||journal.reconciliationRequired;
    return {...base,validJournal:true,needsReconciliation,reason:journal.stop??(incomplete?"unfinished_status":null),
      serviceOrBudgetStop:statusReason,limitMicros:journal.limitMicros,settled:journal.settled,
      estimatedMicros:journal.estimatedMicros,reservedMicros:journal.reservedMicros,steps};
  }catch{
    return {...base,validJournal:false,needsReconciliation:true,reason:"unverifiable_history",
      estimatedMicros:null,settled:null,steps:[] as Step[]};
  }
}
export function describeRecovery(check:ReturnType<typeof recoveryCheck>){
  if(!check.validJournal||check.estimatedMicros===null)return "历史流水缺失或不一致。费用未知，禁止自动重发，请核对原始回执。";
  return [
    "历史请求只读核对。已有 "+check.settled+" 次可计费回执，批次估算 "+usd(check.estimatedMicros)+"。未自动重发。",
    ...check.steps.map(s=>s.key+" / "+s.round+" "+s.phase+" · "+
      (s.state==="settled"?"已取得回执 "+usd(s.costMicros!):s.state==="blocked"?"发送前拦截，所需预留 "+usd(s.holdMicros):
      "状态未知，预留 "+usd(s.holdMicros)+"，不可按零费用重发")),
    check.needsReconciliation?"记录未闭合，先核对历史流水与账单。":"预留金额为本地上界估算，最终费用以账单为准。"
  ].join("\n");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(!process.argv[2])throw Error("Expected a Sol result folder.");
  const check=recoveryCheck(resolve(process.argv[2]));
  console.log(process.argv.includes("--json")?JSON.stringify(check,null,2):describeRecovery(check));
  if(check.needsReconciliation)process.exitCode=2;
}
