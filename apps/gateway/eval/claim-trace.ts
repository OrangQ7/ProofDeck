/** Internal observer for the pinned public benchmark only. No user workspace logging.
 * No prompt, model prose, source quotes or credentials in the diagnostic stream.
 * Exported raw-field indices are zero based. "slot" is the post-validation position. */
import {createHash} from "node:crypto";
import {kinds,clean,type Finding,type Issue} from "../src/modules/vc-screening/analyst-validation.js";
import type {ReviewMode} from "../src/modules/vc-screening/analyst-tools.js";
import {estimateMicros} from "./sol-budget.js";

const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)??"null").digest("hex");
const code=(s:unknown)=>typeof s==="string"&&/^[a-z_]{1,64}$/.test(s)?s:"unknown";
const known=Object.values(kinds).flat();
type Slot={kind?:string;finding?:Finding;code?:string};
type Claim={kind?:unknown;analysis?:unknown;verify?:unknown;sources?:{ref?:unknown}[]};
type Receipt={status:number;standardTier?:boolean;inputTokens:number|null;outputTokens:number|null};
type Response={traces:{round:number;phase:string;digest:string}[];findings:Finding[];matches:unknown[];issues:Issue[];receipts:Receipt[];reason:string|null;partial:boolean};
type Input={excerpts?:{ref:string;location:unknown;file:string}[];allowCorrection?:boolean};
const ref=(x:unknown):x is string=>typeof x==="string"&&/^E[0-9]{1,8}$/.test(x);
const claimKey=(f:Finding)=>digest([f.kind,f.analysis,f.verify,f.sources.map(s=>[s.ref,s.quote])]);
export const issueStage=(s:string)=>{
  if(["stale_review","stale_correction","unreadable_review","prompt_export"].includes(s))return "replay";
  if(s==="budget_exhausted"||s.startsWith("budget_"))return "budget";
  if(/^(?:unresolved_receipt|incomplete_receipt|invalid_budget_request|incomplete_request_trace)$/.test(s))return "accounting";
  if(/^(?:http_\d+|.*_error|timeout|refused|model_mismatch|model_unavailable|unexpected_model)$/.test(s))return "service";
  if(["empty","one_file","offline"].includes(s))return "input";
  if(s.startsWith("review_")||s==="incomplete_coverage")return "review";
  if(/^(invalid_|missing_section|duplicate_finding|truncated_output|source_count)/.test(s))return "structure";
  if(/^(quote_|unknown_ref|source_mismatch|distinct_files|missing_table_context|clipped_qualifier)/.test(s))return "citation";
  if(/^(depth_|unresolved_counterevidence)/.test(s))return "reasoning";
  if(/number|amount|currency|scale|numeric|percent|unit|sign_mismatch|ambiguous_cell/.test(s))return "numeric";
  return "semantics";
};

export class ClaimTrace {
  private round=0;
  private events:Array<{stage:string;round:number;[field:string]:unknown}>=[];
  private slotIds=new WeakMap<object,string>();
  private findingIds=new WeakMap<object,string>();
  private byDigest=new Map<string,string>();
  private selected=new Set<string>();
  private checked=new Set<string>();
  constructor(private mode:ReviewMode,private files:string[],
    private readonly archive?: (id:string,text:{analysis:string;verify:string})=>void){}
  input(t:{round:number;phase:string;digest:string},payload:object){
    this.round=t.round;
    const {excerpts=[],allowCorrection}=payload as Input;
    const sources=excerpts.filter(p=>ref(p.ref)).map(p=>({
      ref:p.ref,fileIndex:this.files.indexOf(p.file),page:/^\d{1,6}$/.test(String(p.location))?Number(p.location):null
    }));
    const added=sources.filter(p=>!this.selected.has(p.ref)).length;
    this.selected=new Set(sources.map(p=>p.ref));
    this.events.push({stage:"retrieval",round:this.round,phase:t.phase,digest:t.digest,sources,added,
      ...(allowCorrection!==undefined?{allowCorrection}:{})});
  }
  shape(state:"json_error"|"invalid_findings"|"lookup"|"truncated"|"findings",size?:number){
    this.events.push({stage:"structure",round:this.round,state,size});
  }
  draft(raw:unknown,index:number,slot:Slot,correction?:number){
    const row=raw as Claim|null;
    const actual=clean(row?.kind);
    const id="r"+this.round+(correction===undefined?".f"+index:".edit"+correction);
    const submitted=Array.isArray(row?.sources)?row.sources:[];
    const refs=submitted.slice(0,8).map(s=>ref(s?.ref)&&this.selected.has(s.ref)?s.ref:null);
    const status=!actual?"missing":kinds[this.mode].includes(actual)?"allowed":known.includes(actual)?"wrong_mode":"other";
    const analysis=clean(row?.analysis),verify=clean(row?.verify);
    this.slotIds.set(slot,id);
    if(slot.finding){
      this.findingIds.set(slot.finding,id);
      // Bind accepted claims after duplicate filtering and counterevidence checks.
    }
    this.events.push({stage:"claim",round:this.round,id,rawIndex:index,correctionOfIndex:correction,
      findingDigest:slot.finding?claimKey(slot.finding):undefined,
      digest:digest([actual,analysis,verify,submitted]),kind:known.includes(actual)?actual:null,kindStatus:status,
      hasAnalysis:!!analysis,hasVerify:!!verify,sourceCount:submitted.length,refs,
      local:slot.code?code(slot.code):"passed",localStage:slot.code?issueStage(slot.code):null});
    // Separate opt-in local record for already public inputs, never part of the report.
    const sanitize=(s:string,n:number)=>/sk-|bearer\s|api[_-]?key|authorization|https?:\/\/|@|[a-z]:[\\/]|[a-zA-Z0-9_-]{35,}/i.test(s)
      ?"[redacted]":s.slice(0,n);
    this.archive?.(id,{analysis:sanitize(analysis,1000),verify:sanitize(verify,500)});
  }
  slots(before:Slot[],after:Slot[]){
    for(const s of after)if(s.finding){
      const id=this.findingIds.get(s.finding);
      if(id)this.byDigest.set(claimKey(s.finding),id);
    }
    this.events.push({stage:"validation",round:this.round,slots:after.map((s,i)=>({
      slot:i,claim:this.slotIds.get(before[i]!)??null,section:s.kind??null,
      decision:s.finding?"passed":code(s.code),failureStage:s.code?issueStage(s.code):null
    }))});
  }
  review(rows:Finding[],checks?:{index:number;verdict:string;replacement?:unknown}[],complete?:boolean){
    this.events.push({stage:"review",round:this.round,valid:!!checks,complete:checks?complete:null,
      checks:rows.map((row,index)=>{
        const check=checks?.find(c=>c.index===index);
        const id=this.findingIds.get(row)??null;
        if(check?.verdict==="supported"&&id)this.checked.add(id);
        return {index,claim:id,verdict:check?code(check.verdict):"invalid",proposal:!!check?.replacement};
      })});
  }
  finish(r:Response,stop:string|null,live:boolean){
    const delivered=stop?[]:r.findings.map(f=>this.byDigest.get(claimKey(f))??null);
    const issues=r.issues.filter(x=>!((stop==="budget_exhausted"||stop&&issueStage(stop)==="replay")&&x.code==="provider_error"))
      .map(x=>({round:x.round,index:x.index,position:x.index===undefined?"whole_response":
        x.code.startsWith("review_")?"review_input":"validation_slot",code:code(x.code),stage:issueStage(x.code)}));
    const reason=stop??r.reason;
    const outcome=delivered.length?(r.partial?"partial":"returned"):r.matches.length?"excerpts_only":"none";
    const costs=live?r.traces.map((_,i)=>{
      const rc=r.receipts[i];
      return rc?.status===200&&rc.standardTier===true&&rc.inputTokens&&rc.outputTokens?
        estimateMicros(rc.inputTokens,rc.outputTokens):null;
    }):[];
    const events=this.events.map(event=>{
      if(event.stage!=="retrieval")return event;
      const {round}=event;
      return {...event,attempt:!live?"offline":r.traces.length<round?"not_sent":
        costs[round-1]==null?"unconfirmed":"receipt"};
    });
    return {format:1,mode:this.mode,events,issues,costsMicros:costs,
      final:{outcome,stop,reason,delivered,reviewApproved:delivered.map(id=>!!id&&this.checked.has(id)),
        fallbackExcerpts:r.matches.length,gaps:r.findings.filter(f=>f.kind==="gap").length,
        stopStage:stop?issueStage(stop):null,inputBlock:reason==="empty"||reason==="one_file"?reason:null}};
  }
}
