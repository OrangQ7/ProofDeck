/** Opt-in continuation of the pinned, closed 15-task run only. The previous
 * build cannot contribute results to the new build's completion rate. */
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {verifyRows} from "../../../scripts/scorecard.mjs";
import {inspectJournal,PUBLIC_LIMIT_MICROS} from "./sol-budget.js";

export function closedSchedule(root:string,fixtures:Record<string,string>){
  const dir=join(root,"sol-followup");
  const previous=verifyRows(dir);
  const history=inspectJournal(join(dir,"budget.jsonl"));
  const read=(name:string)=>JSON.parse(readFileSync(join(dir,name+".json"),"utf8"));
  const manifest=read("manifest"), status=read("status");
  const skip=previous.rows.map((r:{key:string})=>r.key);
  if(previous.action!=="--followup" ||
     manifest.sourceSHA256!=="f1d97ef5f574e48d88a8d93dbb023b9efe8130b98826ad7de9920bf128cff269"||
     !isDeepStrictEqual(manifest.fixtures,fixtures)||manifest.priorAllowanceMicros!==100000||
     history.limitMicros!==900000||history.requests!==39||history.settled!==history.requests||
     history.stop!=="budget_exhausted"||status.stop!==history.stop||status.inFlight!==null||
     history.reconciliationRequired||history.reservedMicros!==0||history.estimatedMicros!==812526||
     status.budget.estimatedMicros!==history.estimatedMicros||skip.length!==15||
     !isDeepStrictEqual(skip,previous.plan.slice(0,15))||
     !isDeepStrictEqual(previous.plan.slice(15),["Li-Auto-ask","Li-Auto-thesis","Li-Auto-challenge"])||
     PUBLIC_LIMIT_MICROS!==1_000_000)throw Error("Prior batch mismatch. No model request sent.");
  return {history,skip,priorCapMicros:1_000_000,combinedCapMicros:2_000_000,priorBuild:previous.build};
}
