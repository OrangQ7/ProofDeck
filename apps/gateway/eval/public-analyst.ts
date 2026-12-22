/** Evaluate an explicit set of public originals, independently of any existing deal database.
 * tsx eval/public-analyst.ts <fixture-dir> [--live | --followup | --offline | --export | --ingest | --bench | --recheck | --trace-test]
 * --live uses the application transport. --export and --ingest are for separate blind reviews.
 * Never label an imported answer a provider result. */
import { createHash } from "node:crypto";
import { version } from "../../../scripts/version.mjs";
import { isDeepStrictEqual } from "node:util";
import { closedSchedule } from "./remaining-run.js";
import { PUBLIC_LIMIT_MICROS, SolBudget } from "./sol-budget.js";
import { stageProbe } from "./trace-probe.js";
import { ClaimTrace } from "./claim-trace.js";
import { recoveryCheck, describeRecovery } from "./recovery.js";
import { confirmBudget, priorRun } from "./sol-followup.js";
import { analyzeRetrieval } from "./analyst-retrieval.js";
import { existsSync, appendFileSync } from "node:fs";
import { channel } from "node:diagnostics_channel";
import { readFile, writeFile, mkdtemp, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createDatabase } from "../src/infrastructure/database/client.js";
import { FilesService } from "../src/modules/files/service.js";
import { VcEvidenceService } from "../src/modules/vc-screening/evidence-service.js";
import { VcImportService } from "../src/modules/vc-screening/import-service.js";
import { VcClaimService } from "../src/modules/vc-screening/claim-service.js";
import { VcScreeningRepository } from "../src/modules/vc-screening/repository.js";
import { VcRubricService } from "../src/modules/vc-screening/rubric-service.js";
import { VcCompanyWorkspaceService } from "../src/modules/vc-screening/workspace-service.js";
import { DEFAULT_ANALYST_MODEL, VcAnalystService, reviewProject } from "../src/modules/vc-screening/analyst-service.js";
import { conflictSources, passages, thinPdfs } from "../src/modules/vc-screening/analyst-tools.js";
import { checkAccess, evaluationConfig, evaluationStop, measure, rejectComparison, reserveOutput, summarize } from "./analyst-eval.js";

const fixtures: Record<string,string> = {
  "a-financialreports.pdf":"0b39b5fbdb6dfc08eac55bda121f70cf427db0d7aefd4f578c0b3e8673d22f52",
  "a-offeringstatement.pdf":"fe1b3fc867bad8f798300b3b6a92f6dac1fad1f88a0a72145eb4735c49b100b7",
  "GitLab_Earnings_Release_2026-09-01.pdf":"4786771c5e782aea266003230beb6b5e63e949ca1723256f17f33340a821dc32",
  "GitLab_Earnings_Release_2026-12-01.pdf":"195b1b610d5c876a5b225b8ab5a4b3e697e3929b78831d84e3196b40e2c96911",
  "Hesai_Group_Financial_Results_2026-11-10.pdf":"56640fb2a17a6ff2e60b792ad11317d8f5b6c175446692edc929754a8adb5c41",
  "Hesai_Group_Earnings_Release_2026-11-16.pdf":"cc2f51bc2fdac2a34df6970fc3c0e3dcf49ecd260ddfa507846f41182ca4d20e",
  "Li_Auto_Financial_Results_2026-11-25.pdf":"784c8165f61e65afda4767bbf160c9a7ef8efc409456c34d1ebfe2feeaa39062",
  "CrowdStrike_Earnings_Release.pdf":"0332144a2bf04435827c6d4d4efdfa36d51a3090ebe777f98d96922f45949bf7",
};
const cases = [
  ["GitLab","GitLab","比较两季收入、同比增速和 GAAP 经营利润率，区分规模、增速与盈利表现。"],
  ["Hesai","Hesai","核对季度净收入、净利润和 lidar 出货量。另一份公告中的授予人数能否代表公司总人数？"],
  ["Hugy","a-","广告收入是否已实现？结合经营现金流和筹资现金流解释企业如何维持经营。"],
  ["CrowdStrike","CrowdStrike","区分期末 ARR 和 net new ARR 的金额、同比增长及客户数量，哪些可以确认？"],
  ["Li Auto","Li_Auto","区分 vehicle margin 和整体 gross margin，本季净利润与自由现金流是否同方向？"],
] as const;
rejectComparison(process.argv.slice(2));
const root = resolve(process.argv[2] || ".");
const action = process.argv[3] ?? "--offline";
const diagnosticTest=action==="--trace-test";
const followup = action === "--followup";
const remaining=action==="--remaining";
const live = action === "--live" || followup || remaining;
if (!["--live","--followup","--remaining","--export","--ingest","--offline","--bench","--recheck","--trace-test"].includes(action) || process.argv.length > 4) throw Error("Unexpected action");
const model = live ? DEFAULT_ANALYST_MODEL : null;
const target = join(root, remaining ? "sol-remaining" : followup ? "sol-followup" : live ? "sol-v1" : action.slice(2));
if (live && existsSync(target)) {
  console.log(describeRecovery(recoveryCheck(target)));
  throw Error("Existing run. No new request sent. Inspect " + target);
}
// A fresh live directory must not mask an earlier follow-up or continuation.
if(live)for(const name of ["sol-followup","sol-remaining"]){
  const earlier=join(root,name);
  if(remaining&&name==="sol-followup")continue; // Verified and pinned below, before any network request.
  if(earlier!==target&&existsSync(earlier)){
    console.log(describeRecovery(recoveryCheck(earlier)));
    throw Error("Earlier batch present. No new request sent.");
  }
}
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const bytes = new Map<string, Buffer>();
for (const [name, expected] of Object.entries(fixtures)) {
  const buffer = await readFile(join(root,name));
  if (sha(buffer) !== expected) throw Error("Unexpected document: "+name);
  bytes.set(name, buffer);
}
const previous = followup ? priorRun(root) : null;
const continuation=remaining?closedSchedule(root,fixtures):null;
const skip=new Set<string>(continuation?.skip??[]);
if (live) console.log("Checking OpenAI access to", model, "before starting.",18-skip.size,"questions, up to",3*(18-skip.size),"generation requests.");
const apiKey = live ? await checkAccess(process.env.OPENAI_API_KEY) : "";
const limit = previous ? await confirmBudget(previous) : PUBLIC_LIMIT_MICROS;
if (previous && JSON.stringify(previous) !== JSON.stringify(priorRun(root))) throw Error("Previous run changed.");
if(continuation&&!isDeepStrictEqual(continuation,closedSchedule(root,fixtures)))throw Error("Previous run changed.");
if (live) console.log("Local estimate limit (USD)", limit / 1e6);
const output = await reserveOutput(target, live);
const code=version();
const identity={build:code.id,sourceSHA256:code.sourceSHA256,action,model};
const replay:Record<string,string>={};
if(action==="--ingest" || action==="--recheck"){
  for(const [name] of cases) for(const mode of ["ask","thesis","challenge","crosscheck"]){
    const task=name.replace(" ","-")+"-"+mode;
    for(const rel of [1,2,3].map(n=>"responses/"+task+"-"+n+".json").concat(action==="--recheck"?["edits/"+task+".json"]:[])){
      if(existsSync(join(root,rel))) replay[rel]=sha(await readFile(join(root,rel)));
    }
  }
}
await writeFile(join(output,"manifest.json"),JSON.stringify({started:new Date().toISOString(),...identity,diagnostics:1,code,fixtures,replay,questions:cases,...(continuation?{previous:continuation,priorAllowanceMicros:continuation.priorCapMicros}:{}),...(previous?{previous,priorAllowanceMicros:PUBLIC_LIMIT_MICROS-limit}:{})},null,2),{flag:"wx"});
let taskKey="";
let evaluationTrace:ClaimTrace|undefined;
// Only this runner has verified the eight file hashes above. This option never
// applies to the application, its database or a general-purpose model provider.
const keepDrafts=live&&process.env.PROOFDECK_PUBLIC_DRAFTS==="1";
if(keepDrafts) console.log("Opt-in: redacted public draft text is held locally, separate from stage metadata.");
const budget = live ? new SolBudget(join(output,"budget.jsonl"),()=>taskKey,limit) : undefined;
if(live) channel("proofdeck.analyst.attempt").subscribe(message=>{
  appendFileSync(join(output,"attempts.jsonl"),JSON.stringify({
    ...identity,utc:new Date().toISOString(),key:taskKey,...(message as object)
  })+"\n",{flush:true});
});
console.log("Results:",output);
async function save(name: string, value: unknown) {
  const file = join(output, name + ".json");
  await writeFile(file + ".tmp", JSON.stringify({...identity,...(value as object)}, null, 2));
  await rename(file + ".tmp", file);
}
const temp = await mkdtemp(join(tmpdir(),"pd-public-eval-"));
const {db,sqlite} = createDatabase(join(temp,"eval.sqlite"),resolve(import.meta.dirname,"../drizzle"));
try {
  const storage = new FilesService(db,temp); storage.initializeCatalog();
  const repo = new VcScreeningRepository(sqlite); repo.ensureDefaultFund();
  const evidence = new VcEvidenceService(sqlite,storage);
  const imports = new VcImportService(sqlite,storage); imports.setEvidencePipeline(evidence);
  new VcRubricService(sqlite).ensureTemplates("eval");
  const claims = new VcClaimService(sqlite);
  const workspace = new VcCompanyWorkspaceService(sqlite,repo,claims,evidence);
  const started = new Date().toISOString();
  const service = new VcAnalystService(sqlite, workspace, () => budget ? {...evaluationConfig(apiKey),attemptGuard:budget,evaluationTrace} : {provider:"local"});
  const rows: Array<ReturnType<typeof measure> & { key: string }> = [];
  const timings: Array<{key:string;firstMs:number;repeatMs:number[]}> = [];
  const retrieval: ReturnType<typeof analyzeRetrieval>[] = [];
  let stop: string | null = null;
  let unscored=0;
  const seenIds=new Set<string>();
  async function status(inFlight: { key: string; model: string } | null = null) {
    if (action==="--bench") {
      const median=(values:number[])=>{
        const ordered=[...values].sort((a,b)=>a-b);
        const i=Math.floor(ordered.length/2);
        return ordered.length ? (ordered[i]!+ordered[Math.floor((ordered.length-1)/2)]!)/2 : null;
      };
      await save("status",{action,started,done:timings.length===18,calls:0,timings,
        firstMedianMs:median(timings.map(t=>t.firstMs)),repeatMedianMs:median(timings.flatMap(t=>t.repeatMs)),
        retrieval:retrieval.map(({name,targets,top5,context,broadTargets,broadContext,chars})=>
          ({name,targets,top5,context,broadTargets,broadContext,chars}))});
      return;
    }
    await save("status", {action, started, model, done:rows.length === 18-skip.size && !stop && !unscored, rows,
      ...(["--ingest","--recheck"].includes(action) ? {unscored} : {}),
      totals:live ? summarize(rows) : undefined, budget:budget?.snapshot(), inFlight, stop});
  }
  await status();
  outer: for (const [name,prefix,query] of cases) {
    if(continuation && name!=="Li Auto")continue;
    const {dealId} = imports.createCompanyDeal({name,stage:"Unspecified",actor:"eval"});
    const files = [...bytes.keys()].filter(file => file.startsWith(prefix));
    console.log(name, "importing", files.length, "complete PDFs");
    for(const filename of files) {
      const doc = await imports.uploadMaterial({dealId,filename,buffer:bytes.get(filename)!,uploadedBy:"eval"});
      if (doc.processingStatus !== "ready") throw Error("Incomplete import: "+filename);
    }
    claims.analyzeDeal(dealId,"eval");
    const ws = workspace.company(dealId);
    const pool = passages(ws.evidence);
    if (thinPdfs(pool).size || new Set(pool.map(p=>p.item.materialId)).size !== files.length)
      throw Error("Incomplete coverage: "+name);
    if (pool.some(p => /file:\/\/\/|[a-z]:[\\/]Users[\\/]/i.test(p.text))) throw Error("Local footer in excerpts");
    const conflicts = conflictSources(pool,ws.conflicts);
    const pages = files.map(file=>({file,count:new Set(pool.filter(p=>p.item.materialTitle===file).map(p=>p.item.locationValue)).size}));
    if (action === "--bench") {
      const stats=analyzeRetrieval(name,pool);
      retrieval.push(stats);
      await save(name.replace(" ", "-") + "-retrieval",stats);
    }
    for (const mode of ["ask","crosscheck","thesis","challenge"] as const) {
      if (mode === "crosscheck" && files.length < 2) continue;
      const key = name.replace(" ","-")+"-"+mode;
      if(skip.has(key))continue;
      if(continuation && !["Li-Auto-ask","Li-Auto-thesis","Li-Auto-challenge"].includes(key))throw Error("Not an unsent task");
      taskKey=key;
      const request = {mode, locale:"zh" as const, question:mode==="ask"?query:""};
      if (action === "--bench") {
        const samples:number[] = [];
        let answer: string | undefined;
        let tables: unknown;
        for (let i=0;i<6;i++) {
          const start=performance.now();
          const output=await service.review(dealId,request);
          samples.push(performance.now()-start);
          if (output.traces.length || output.receipts.length || output.reason!=="offline" || !output.matches.length)
            throw Error("Expected evidence only: "+key);
          const snapshot=JSON.stringify(output.matches);
          tables=output.reconciliations;
          if (answer && snapshot!==answer) throw Error("Repeat result changed: "+key);
          answer=snapshot;
        }
        const timing={key,firstMs:samples[0]!,repeatMs:samples.slice(1)};
        timings.push(timing);
        await save(key,{...timing,pages,passages:pool.length,matches:JSON.parse(answer!),tables});
        await status();
        console.log(key,samples.map(ms=>ms.toFixed(1)).join(" "));
        continue;
      }
      evaluationTrace=new ClaimTrace(mode,files,keepDrafts?(id,draft)=>{
        appendFileSync(join(output,key+"-public-drafts.jsonl"),JSON.stringify({id,...draft})+"\n",{flush:true});
      }:undefined);
      if (model) await status({key, model});
      const before = Date.now();
      let attempt=0;
      let replayError:string|undefined;
      // Offline editorial annotations are not model receipts. A proposed edit
      // must match the original draft and the last check must bind to the
      // exact candidate actually produced by the application.
      const editPath=join(root,"edits",key+".json");
      const recheck=action==="--recheck" && existsSync(editPath);
      const raw = live || action === "--offline" ? await service.review(dealId, request)
        : await reviewProject(pool, conflicts, request, {provider:"openai",model:DEFAULT_ANALYST_MODEL,apiKey:"offline-fixture",independentReview:diagnosticTest||action==="--recheck",evaluationTrace},
          async(system,input) => {
            const round = ++attempt;
            if(diagnosticTest)return JSON.stringify(stageProbe(mode,round,JSON.parse(input)));
            const prompt = {system, input:JSON.parse(input), digest:sha(system+"\n"+input)};
            await save(key+"-prompt-"+round,prompt);
            if (action === "--export") throw new Error("Export only");
            replayError="unreadable_review";
            if (recheck && round===2 && prompt.input.allowCorrection===true) {
              const edit=JSON.parse(await readFile(editPath,"utf8"));
              if (edit.draftDigest!==sha(JSON.stringify(prompt.input.findings))) {replayError="stale_correction";throw Error("Stale correction");}
              replayError=undefined;
              return JSON.stringify({checks:edit.checks,complete:edit.complete});
            }
            const answer = JSON.parse((await readFile(join(root,"responses",key+"-"+round+".json"),"utf8")).replace(/^\uFEFF/,""));
            if (answer.digest !== prompt.digest) {replayError="stale_review";throw Error("Stale review");}
            replayError=undefined;
            return JSON.stringify(answer.response);
          });
      if(replayError){unscored++;process.exitCode=2;}
      const offlineLabel = diagnosticTest?"synthetic-trace-test":action === "--export" ? "export" : "independent-blind-review";
      const result = live || action === "--offline" ? raw : {
        ...raw, ...(replayError?{findings:[],partial:false,reason:replayError}:{}),engine:offlineLabel, ...("reviewedBy" in raw && raw.reviewedBy ? {reviewedBy:offlineLabel}:{}),
        traces:raw.traces.map(t => ({...t,model:offlineLabel})),
      };
      const metrics = measure(result, ws.evidence, live, seenIds);
      if(diagnosticTest){ metrics.valid=false;metrics.partial=false;metrics.reviewed=false; }
      const blocked=budget?.snapshot().stop;
      const diagnosis = evaluationStop(metrics.stop, blocked);
      const row = {key,ms:Date.now()-before,pages,...metrics,attempts:live ? metrics.calls : attempt,
        ...(blocked || replayError ? {valid:false,partial:false} : {}),
        ...(blocked ? {budgetStop:blocked} : {}),
        stop:diagnosis,
        reason:action==="--export" ? "prompt_export" : replayError ?? diagnosis ?? result.reason};
      const diagnostic=evaluationTrace.finish(result,diagnosis??replayError??(action==="--export"?"prompt_export":null),live);
      if(diagnosticTest){
        const trace=diagnostic;
        if(result.receipts.length||!trace.events.length||!trace.events.some(e=>"stage" in e&&e.stage==="claim")||
           (mode==="ask"&&trace.final.delivered[0]!=="r2.f0")||
           (mode==="crosscheck"&&!trace.events.some(e=>"stage" in e&&e.stage==="review"))||
           (mode!=="ask"&&trace.final.delivered.length))throw Error("Trace probe failed: "+key);
      }
      rows.push(row);
      await save(key,{...row,action,started,model,request,diagnostic,
        result:blocked?{...result,findings:[],reason:blocked,partial:false}:result});
      stop = row.stop;
      await status();
      console.log(key, model ?? action, diagnosticTest?"diagnostic trace verified":row.reason || (row.valid ? "complete" : row.partial ? "partial" : "failed"),
        row.sourceMatches+"/"+row.citations, "citations", row.calls, "API calls");
      if (live && !row.valid) process.exitCode=1;
      if (stop) {
        console.error("STOP:",stop,"Review saved results before any further run.");
        process.exitCode=1;
        break outer;
      }
    }
  }
  if (live) console.table([summarize(rows)]);
} finally {
  sqlite.close();
  await rm(temp,{recursive:true,force:true});
}
