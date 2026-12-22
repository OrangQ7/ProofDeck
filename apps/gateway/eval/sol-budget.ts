/** One public benchmark, standard service, plain-text chat, no paid tools.
 * Snapshot 2026-12-19 https://developers.openai.com/api/docs/pricing
 * Values are integer micro-USD, not the provider's invoice. */
import { appendFileSync, readFileSync } from "node:fs";
import { VC_OPENAI_MODEL, isSolModel } from "../src/modules/vc-screening/openai-model.js";
import type { AnalystAttempt, ModelReceipt } from "../src/modules/vc-screening/analyst-service.js";

export function estimateMicros(input:number, output:number):number {
  if (![input,output].every(n=>Number.isSafeInteger(n) && n>=0)) throw Error("Invalid usage");
  const value=input<=272000 ? 2*input+10*output : 4*input+15*output;
  if(!Number.isSafeInteger(value))throw Error("Usage overflow");
  return value;
}
export const PUBLIC_LIMIT_MICROS=1_000_000;

export class SolBudget {
  private spent=0;
  private reserved=0;
  private sequence=0;
  private stopped:string|null=null;
  private readonly ids=new Set<string>();
  constructor(private readonly file:string, private readonly task:()=>string,
    private readonly limit=PUBLIC_LIMIT_MICROS) {
    if(!Number.isSafeInteger(limit)||limit<=0||limit>PUBLIC_LIMIT_MICROS)throw Error("Invalid evaluation budget");
    // Exclusive creation complements the existing per-run directory reservation.
    this.record({event:"budget",limit,model:VC_OPENAI_MODEL,pricing:"standard-2026-12-19"},"wx");
  }
  private record(entry:object, flag="a"){
    try{
      appendFileSync(this.file,JSON.stringify({utc:new Date().toISOString(),...entry})+"\n",{flag,flush:true});
    }catch{
      this.stopped="budget_log_error";
      throw Error("Unable to journal evaluation");
    }
  }
  snapshot(){
    return {limitMicros:this.limit,estimatedMicros:this.spent,reservedMicros:this.reserved,
      requests:this.sequence,stop:this.stopped,estimateOnly:true};
  }
  reserve(attempt:AnalystAttempt){
    if(this.stopped||this.reserved)throw Error("Evaluation locked");
    const {inputBytes,maxOutputTokens,model,phase,round,digest}=attempt;
    const key=this.task();
    // UTF-8 byte count over both messages plus a framing allowance. Only this
    // two-message text format includes the serialized strict response schema.
    if(!key||model!==VC_OPENAI_MODEL||!Number.isSafeInteger(inputBytes)||inputBytes<=0||
      !Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<=0||maxOutputTokens>4200||
      !Number.isInteger(round)||round<1||round>3||this.sequence>=54||
      !/^[0-9a-f]{64}$/.test(digest)){
      this.stopped="invalid_budget_request";
      throw Error("Out of scope evaluation request");
    }
    const maxInput=inputBytes+512;
    const hold=estimateMicros(maxInput,maxOutputTokens);
    if(round>1)console.log("下一次请求 "+(/^[A-Za-z-]{1,40}$/.test(key)?key:"当前题")+" / "+phase+"。本批已估算 $"+(this.spent/1e6).toFixed(6)+
      "，本次预留 $"+(hold/1e6).toFixed(6)+"，批次可用 $"+((this.limit-this.spent)/1e6).toFixed(6)+
      (hold>this.limit-this.spent?"，超出预算，未发送。":"。预留金额不等于实际扣费。"));
    if(hold>this.limit-this.spent){
      this.stopped="budget_exhausted";
      this.record({key,event:"blocked",reason:this.stopped,phase,round,digest,hold,spent:this.spent});
      throw Error("Evaluation budget exhausted");
    }
    const sequence=++this.sequence;
    this.reserved=hold;
    this.record({event:"reserved",key,sequence,phase,round,digest,hold,maxInput,maxOutputTokens});
    let closed=false;
    return (receipt:ModelReceipt|null)=>{
      if(closed)throw Error("Already settled");
      closed=true;
      const {requestId,inputTokens,outputTokens}=receipt??{};
      if(!receipt||receipt.standardTier!==true||receipt.status!==200||!isSolModel(receipt.model)||!requestId||
        !/^[\w-]{1,128}$/.test(requestId)||requestId.includes("sk-")||this.ids.has(requestId)||
        !inputTokens||!outputTokens||!Number.isSafeInteger(inputTokens)||!Number.isSafeInteger(outputTokens)||
        inputTokens<1||outputTokens<1||inputTokens>maxInput||outputTokens>maxOutputTokens){
        this.stopped="unresolved_receipt";
        this.record({event:"unresolved",key,sequence,hold});
        return;
      }
      const cost=estimateMicros(inputTokens,outputTokens);
      this.record({event:"settled",key,sequence,requestId,inputTokens,outputTokens,cost});
      this.ids.add(requestId);
      this.spent+=cost;
      this.reserved=0;
    };
  }
}

// Rebuild the local estimate even if the process died before updating status.json.
// Never resume a run, infer that a POST was received, or print sensitive identifiers.
export function inspectJournal(file:string) {
  let limitMicros=0, estimatedMicros=0, requests=0, settled=0;
  let stop:string|null=null;
  const ids=new Set<string>();
  let open:{key:string;sequence:number;hold:number;maxInput:number;maxOutputTokens:number}|null=null;
  const requireValid=(ok:boolean)=>{if(!ok)throw Error("Invalid journal");};
  try{
    const lines=readFileSync(file,"utf8").trimEnd().split(/\r?\n/);
    const head=JSON.parse(lines.shift()!);
    requireValid(head.event==="budget" && head.model===VC_OPENAI_MODEL && head.pricing==="standard-2026-12-19" &&
      Number.isSafeInteger(head.limit) && head.limit>0 && head.limit<=PUBLIC_LIMIT_MICROS);
    limitMicros=head.limit;
    for(const line of lines){
      const row=JSON.parse(line);
      requireValid(!stop && typeof row.key==="string" && !!row.key);
      if(row.event==="blocked"){
        requireValid(!open && row.reason==="budget_exhausted" && row.spent===estimatedMicros &&
          Number.isSafeInteger(row.hold) && row.hold>limitMicros-estimatedMicros);
        stop="budget_exhausted";
      }else if(row.event==="reserved"){
        requireValid(!open && row.sequence===requests+1 && requests<54 && row.maxInput>512 &&
          row.maxOutputTokens>0 && row.maxOutputTokens<=4200 &&
          row.hold===estimateMicros(row.maxInput,row.maxOutputTokens) && row.hold<=limitMicros-estimatedMicros);
        open=row;
        requests++;
      }else{
        if(!open||open.sequence!==row.sequence||open.key!==row.key)throw Error("Unexpected entry");
        if(row.event==="unresolved"){
          requireValid(row.hold===open.hold);
          stop="unresolved_receipt";
          continue;
        }
        requireValid(row.event==="settled" && typeof row.requestId==="string" && !!row.requestId &&
          !ids.has(row.requestId) && row.inputTokens>0 && row.inputTokens<=open.maxInput &&
          row.outputTokens>0 && row.outputTokens<=open.maxOutputTokens &&
          row.cost===estimateMicros(row.inputTokens,row.outputTokens));
        ids.add(row.requestId);
        estimatedMicros+=row.cost;
        settled++;
        open=null;
      }
    }
  }catch{stop="invalid_journal";}
  if(!stop && open)stop="interrupted_reservation";
  return {limitMicros,estimatedMicros,reservedMicros:open?.hold??0,requests,settled,stop,
    estimateOnly:true,billingVerified:false,reconciliationRequired:!!stop && stop!=="budget_exhausted"};
}
