import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { auditSolHistory } from "../apps/gateway/eval/audit-sol-history.ts";

const model = "gpt-6.2-sol";
const denied = { model, attemptedGenerations:0, verified:false,
  requests:[{method:"GET",path:"/models",http:401,requestId:"private-denied"}] };
const probe = { model, attemptedGenerations:1, verified:true, returned:model, inputTokens:12, outputTokens:4,
  requests:[{method:"GET",path:"/models",http:200,requestId:"private-check"},
    {method:"POST",path:"/chat/completions",http:200,requestId:"private-probe"}] };
const access = { type:"access", expected:model, sequence:0, requestId:"private-access", status:200 };
const first = { type:"generation", expected:model, sequence:1, requestId:"private-first", status:200,
  returned:model, input:4451, output:654 };
const second = { ...first, sequence:2, requestId:"private-second", input:5452, output:559 };
const status = { action:"--live", model, done:false, rows:[], inFlight:{key:"private-task",model},
  totals:{attempted:0,calls:0,inputTokens:0,outputTokens:0} };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"proofdeck-history-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const put = (path,value) => writeFileSync(join(dir,path),typeof value === "string" ? value : JSON.stringify(value));
  const run = (...rows) => put("run.jsonl",rows.map(r=>typeof r === "string" ? r : JSON.stringify(r)).join("\r\n")+"\r\n");
  mkdirSync(join(dir,"public/sol-v1"),{recursive:true});
  put("probe-1.json",denied);
  put("probe-2.json",probe);
  run(access,first,second);
  put("public/sol-v1/status.json",status);
  return { dir, put, run, audit:()=>auditSolHistory(dir) };
}

test("legacy Sol history estimates recorded generations and separates an interrupted task from known calls", t=>{
  const { dir,put,audit } = fixture(t);
  put("P0-BASELINE.json",{live:{calls:100}});
  put("public/sol-v1/attempts.jsonl","unrelated");
  const before = readFileSync(join(dir,"run.jsonl"));
  const report = audit();
  assert.deepEqual(report,{
    estimateOnly:true,billingVerified:false,estimateMicros:32000,calls:3,inputTokens:9915,outputTokens:1217,
    accessChecks:3,accessFailures:1,duplicateReceipts:0,unresolvedGenerations:0,completedRows:0,inFlight:true,
    reconciliationRequired:true,issues:["in_flight_task"],
  });
  assert.deepEqual(readFileSync(join(dir,"run.jsonl")),before);
  assert.doesNotMatch(JSON.stringify(report),/private-/);
});

test("duplicate request IDs are counted once across probes and JSONL, conflicting receipts are quarantined", t=>{
  const { put,run,audit } = fixture(t);
  put("probe-3.json",probe);
  run(access,first,first,second,{...first,sequence:3,requestId:"private-probe",input:12,output:4});
  const result = audit();
  assert.equal(result.duplicateReceipts,4);
  assert.equal(result.estimateMicros,32000);
  assert.equal(result.calls,3);
  assert.equal(result.accessChecks,3);
  run(access,first,{...first,output:3000},second);
  const conflict = audit();
  assert.ok(conflict.issues.includes("conflicting_receipts"));
  assert.equal(conflict.unresolvedGenerations,1);
  assert.equal(conflict.calls,2);
  assert.equal(conflict.inputTokens,12 + second.input);
});

test("untrusted records cannot inject diagnostics, corrupt valid usage or disappear on a partial JSONL write", t=>{
  const { put,run,audit } = fixture(t);
  put("probe-3.json","private-probe-data");
  run(access,first,{...second,input:-1},{...second,sequence:3,requestId:"private-3",output:"100"},
    {...second,sequence:4,requestId:"private-4",returned:"private-model"},
    {...second,sequence:5,requestId:{toString:"private-object"}},
    {...second,sequence:6,requestId:"private-6",input:Number.MAX_SAFE_INTEGER},
    {...second,sequence:8,requestId:"private-8",status:500},'{"id":"private-truncated');
  put("public/sol-v1/status.json",{...status,inFlight:null});
  const report = audit();
  assert.equal(report.calls,2);
  assert.equal(report.unresolvedGenerations,6);
  assert.equal(report.reconciliationRequired,true);
  for (const issue of ["malformed_probe","malformed_run","run_sequence_gap","status_receipts_mismatch",
    "missing_or_invalid_request_id","unverified_generation","invalid_cost"]) assert.ok(report.issues.includes(issue),issue);
  assert.doesNotMatch(JSON.stringify(report),/private-/);
});

test("a missing historical root is never a clean zero-spend report", t=>{
  const { dir,put,run,audit } = fixture(t);
  const report = auditSolHistory(join(dir,"private-missing-folder"));
  assert.equal(report.inFlight,null);
  assert.equal(report.completedRows,null);
  assert.equal(report.reconciliationRequired,true);
  assert.ok(report.issues.includes("unreadable_status"));
  assert.doesNotMatch(JSON.stringify(report),/private-/);
  put("probe-2.json",{...probe,requests:[probe.requests[0]]});
  put("public/sol-v1/status.json",{...status,inFlight:null});
  run(access);
  const incomplete = audit();
  assert.equal(incomplete.unresolvedGenerations,1);
  assert.equal(incomplete.estimateMicros,0);
  assert.deepEqual(incomplete.issues,["invalid_probe","unfinished_run"]);
});

test("per-request pricing and matching closed rows do not imply provider billing verification", t=>{
  const { run,put,audit } = fixture(t);
  run(access,{...first,input:145000},{...second,input:150000});
  put("public/sol-v1/status.json",{...status,rows:[{}],inFlight:null,stop:"limit",
    totals:{attempted:1,calls:2,inputTokens:295000,outputTokens:1213}});
  const report = audit();
  assert.equal(report.estimateMicros,2*295012+10*1217);
  assert.equal(report.completedRows,1);
  assert.equal(report.inFlight,false);
  assert.deepEqual(report.issues,[]);
  assert.equal(report.billingVerified,false);
  assert.equal(report.estimateOnly,true);
});
