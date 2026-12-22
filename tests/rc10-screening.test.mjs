import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { computeScreeningResult, explainSuggestion } from "../apps/gateway/src/modules/vc-screening/rubric-service.ts";
import { validateOutput } from "../apps/gateway/src/modules/vc-screening/screening-agent-service.ts";
import { computeRankingScore } from "../apps/vc-web/src/api.ts";

const actor = "Analyst";
const requestHeaders = { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "rc10-screen-"));
  const app = await buildServer(dir);
  t.after(async () => { await app.close(); await rm(dir, {recursive:true, force:true, maxRetries:3}); });
  async function api(path, payload, method = payload ? "POST" : "GET") {
    const res = await app.inject({ method, payload, url:"/v1/vc/"+path, headers:requestHeaders });
    assert.ok(res.statusCode < 300, path + " " + res.statusCode + " " + res.body.slice(0, 150));
    return res.body ? res.json() : null;
  }
  const setStages = targetStages => api("fund-settings", {
    targetStages, thesis:"UK business software.", targetSectors:["B2B SaaS"], targetGeographies:["United Kingdom"],
    hardExclusions:[], checkSizeMin:200_000, checkSizeMax:2_000_000, actor,
  }, "PATCH");
  const {rubrics} = await setStages(["Seed"]);
  const {dealId} = await api("companies", { name:"Example Oakbridge", stage:"Seed", sector:"B2B SaaS",
    geography:"United Kingdom", requestedCheckSize:500_000, actor });
  const call = (path, body) => api("deals/"+dealId+"/"+path, body);
  async function upload(filename, text) {
    await call("materials", {filename, uploadedBy:actor, contentBase64:Buffer.from(text).toString("base64")});
    await call("claims/analyze", {actor});
  }
  const criteria = rubrics.find(r=>r.stage==="Seed" && r.status==="published").criteria;
  await upload("Deck.md", ["November 2026 ARR GBP 1,200,000.", ...criteria.map(c=>c.label+" evidence for review.")].join("\n\n"));
  const {evidence} = await call("workspace");
  const scores = criteria.map(c=>({criterionKey:c.criterionKey,rawScore:3,rationale:"Analyst assessment",
    evidenceIds:[evidence.find(e=>e.quotedText.includes(c.label+" evidence")).id]}));
  const evaluate = (criterionScores=scores,criticalRiskCount=0) => call("evaluation-runs",{actor,criterionScores,criticalRiskCount});
  const replay = runId => api("evaluation-runs/"+runId+"/reproduce");
  const live = async () => {
    const ws = await call("workspace");
    const row = (await api("dashboard")).items.find(d=>d.id===dealId);
    assert.equal(row.suggestedResult, ws.deal.suggestedResult);
    return ws;
  };
  return {call, api, dealId, upload, evaluate, live, setStages, scores, replay};
}

test("Unknown criteria with citations cannot turn a single favourable or adverse rating into a decision", async t=>{
  const {evaluate,live,scores,replay}=await fixture(t);
  for (const only of [4,0]) {
    const run=await evaluate(scores.map((item,i)=>({...item,rawScore:i===0?only:null,confidence:null})));
    assert.equal(run.evidenceCoverage,100);
    assert.equal(run.scoredCoverage,10);
    assert.equal(run.suggestedResult,"watch");
    const {deal,runs}=await live();
    assert.equal(runs[0].criteria.filter(c=>c.rawScore===null).length,15);
    assert.ok(runs[0].criteria.every(c=>c.confidence===null));
    assert.equal(runs[0].score,only===4?100:0);
    assert.equal(deal.scoredCoverage,10);
    assert.equal(deal.suggestedResult,"watch");
    assert.match(deal.suggestionReason,/10%/);
    const replayed=await replay(run.runId);
    assert.ok(replayed.matchesStored);
    assert.equal(replayed.scoredCoverage,10);
    assert.equal(deal.screeningScore,null);
    assert.equal(computeRankingScore(deal),-1);
    const raw={...deal,screeningScore:runs[0].score};
    const rank=computeRankingScore(raw);
    assert.ok(Math.abs(rank-50)<Math.abs(computeRankingScore({...raw,scoredCoverage:100})-50));
  }
  const valid=await evaluate();
  assert.equal(valid.suggestedResult,"proceed");
  assert.ok((await replay(valid.runId)).matchesStored);
  const flagged=await evaluate(scores,1);
  assert.equal(flagged.suggestedResult,"watch_requires_review");
  assert.match((await live()).deal.suggestionReason,/1 项/);
});

test("Fund stage is distinct from the scoring template and a changed mandate leaves the old decision intact",async t=>{
  const {evaluate,live,call,setStages,replay}=await fixture(t);
  const accepted=await evaluate();
  assert.equal(accepted.suggestedResult,"proceed");
  await setStages(["Series A"]);
  const fit=await call("fund-fit");
  assert.equal(fit.status,"fail");
  assert.ok(fit.gates.some(g=>g.status==="fail"&&g.actualValue==="Seed"&&g.expectedValue.includes("Series A")));
  const stale=await live();
  assert.equal(stale.deal.suggestedResult,"watch_requires_review");
  assert.equal(stale.runs[0].suggestedResult,"proceed");
  assert.ok((await replay(accepted.runId)).matchesStored);
  const mismatch=await evaluate();
  assert.equal(mismatch.suggestedResult,"reject");
  assert.equal((await live()).deal.fundFit,"fail");
  await setStages([]);
  assert.equal((await call("fund-fit")).status,"unknown");
  assert.equal((await evaluate()).suggestedResult,"watch_requires_review");
});

test("An ARR conflict suspends a live proceed, preserves its history and is pinned to a new evaluation",async t=>{
  const {evaluate,live,upload,api,replay,scores}=await fixture(t);
  const original=await evaluate();
  assert.equal(original.suggestedResult,"proceed");
  await upload("Ledger.md","November 2026 ARR GBP 900,000.");
  const conflict=await live();
  assert.equal(conflict.deal.openConflicts,1);
  assert.equal(conflict.deal.suggestedResult,"watch_requires_review");
  assert.equal(conflict.runs[0].suggestedResult,"proceed");
  assert.match(conflict.deal.suggestionReason,/冲突/);
  const held=await evaluate();
  assert.equal(held.suggestedResult,"watch_requires_review");
  const weak=await evaluate(scores.map(c=>({...c,rawScore:1})));
  assert.equal(weak.suggestedResult,"watch_requires_review");
  await api("conflicts/"+conflict.conflicts[0].id+"/dismiss",{actor,reason:"Different contract populations confirmed."});
  assert.ok((await replay(held.runId)).matchesStored);
  assert.equal((await live()).deal.suggestedResult,"watch_requires_review");
  assert.equal((await evaluate()).suggestedResult,"proceed");
  assert.equal((await evaluate(scores.map(c=>({...c,rawScore:1})))).suggestedResult,"reject");
});

test("A withdrawn manual citation removes the live score without rewriting evaluation history",async t=>{
  const {evaluate,live,api,scores,replay}=await fixture(t);
  const original=await evaluate();
  await api("evidence/"+scores[0].evidenceIds[0]+"/disable",{actor,reason:"Wrong source version"});
  const {deal,runs}=await live();
  assert.equal(deal.suggestedResult,"watch_requires_review");
  assert.equal(deal.screeningScore,null);
  assert.equal(deal.latestRunId,null);
  assert.equal(runs[0].score,75);
  assert.ok((await replay(original.runId)).matchesStored);
});

test("Historical v3 snapshots retain their original citation rule and v4 uses the weighted scored share",()=>{
  const sparse=[{weightBps:3999,evidenceCount:1,rawScore:4},{weightBps:6001,evidenceCount:1,rawScore:null}];
  assert.equal(computeScreeningResult(sparse,"pass",0,"v3").suggestedResult,"proceed");
  assert.equal(computeScreeningResult(sparse,"pass",0).suggestedResult,"watch");
  const unsupported=[{weightBps:10000,evidenceCount:0,rawScore:4}];
  assert.equal(computeScreeningResult(unsupported,"pass",0,"v3").screeningScore,100);
  assert.equal(computeScreeningResult(unsupported,"pass",0,"v3").scoredCoverage,0);
  assert.equal(computeScreeningResult(unsupported,"pass",0).screeningScore,null);
  const below=computeScreeningResult([{weightBps:5499,evidenceCount:1,rawScore:4},
    {weightBps:4501,evidenceCount:1,rawScore:0}],"pass",0);
  assert.equal(below.suggestedResult,"reject");
  assert.match(explainSuggestion({...below,fundFit:"pass",criticalRiskCount:0}),/54\.99.*55/);
  for(const [weight,good,poor] of [[4000,"watch_requires_review","reject"],[6499,"watch_requires_review","reject"],[6500,"proceed","reject"]]){
    const outcome=score=>computeScreeningResult([{weightBps:weight,evidenceCount:1,rawScore:score},
      {weightBps:10000-weight,evidenceCount:1,rawScore:null}],"pass",0).suggestedResult;
    assert.equal(outcome(4),good); assert.equal(outcome(0),poor);
  }
});

test("A missing cheque or unset fund limit stays unknown, not a zero that disqualifies the deal",async t=>{
  const {api,call,dealId}=await fixture(t);
  const created=await api("companies",{actor,name:"Example Elm",stage:"Seed",geography:"United Kingdom",
    sector:"B2B SaaS",requestedCheckSize:null});
  assert.equal((await api("deals/"+created.dealId+"/fund-fit")).status,"unknown");
  const changed=await api("deals/"+dealId+"/check-size",{actor,requestedCheckSize:null,reason:"Negotiations pending."},"PATCH");
  assert.equal(changed.requestedCheckSize,null);
  assert.equal((await call("fund-fit")).status,"unknown");
  const {fund}=await api("fund-settings",{actor,thesis:"UK software",targetStages:["Seed"],targetSectors:["B2B SaaS"],
    targetGeographies:["United Kingdom"],hardExclusions:[],checkSizeMin:null,checkSizeMax:null,defaultCheckSize:null,fundSize:null},"PATCH");
  for(const key of ["checkSizeMin","checkSizeMax","defaultCheckSize","fundSize"])assert.equal(fund[key],null,key);
});

test("A partial model run cannot issue a positive or negative decision even with high weighted coverage",async t=>{
  const {api,call,live,replay}=await fixture(t);
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    assert.equal(new URL(url).hostname,"mock.invalid");
    const body=JSON.parse(init.body),input=JSON.parse(body.messages[1].content);
    const {dimensionKey}=input;
    const criteria=input.criteria.map(({criterionKey,label})=>({
      criterionKey,score:3,confidence:.8,assessment:"Checked supporting record",
      evidenceIds:[(input.evidence.find(e=>e.quotedText.includes(label))??input.evidence[0]).id],
      conflictingEvidenceIds:[],missingInformation:[],inference:false,
    }));
    const content=JSON.stringify({dimensionKey,summary:"Read documents",criticalRisks:[],
      criteria:dimensionKey==="financing_deal"?[]:criteria});
    return Response.json({model:body.model,usage:{prompt_tokens:10,completion_tokens:10},
      choices:[{finish_reason:"stop",message:{content}}]},{headers:{"x-request-id":"req_test_"+dimensionKey}});
  });
  await api("runtime-config",{provider:"openai",model:"gpt-6.2-sol",baseUrl:"https://mock.invalid/v1",
    apiKey:"test-only",pdfVisionMode:"off"},"PUT");
  const run=await call("screening-runs",{actor});
  for(let i=0;i<100;i++){
    const state=await api("screening-runs/"+run.id);
    if(state.status==="completed") break;
    await new Promise(resolve=>setTimeout(resolve,15));
  }
  const {deal}=await live();
  assert.equal(deal.incompleteModules,1);
  assert.equal(deal.scoredCoverage,95);
  assert.equal(deal.suggestedResult,"watch_requires_review");
  assert.match(deal.suggestionReason,/模块/);
  const reproduction=await replay(run.id);
  assert.ok(reproduction.matchesStored);
  assert.equal(reproduction.suggestedResult,"watch_requires_review");
});

test("A module cannot claim post-financing runway as present cash or coerce a malformed score",()=>{
  const quote="If this round closes, our cash runway will extend to 18 months.";
  const input={dimensionKey:"financing_deal",criteria:[{criterionKey:"runway"}],evidence:[{id:"q",quotedText:quote}]};
  const valid={dimensionKey:input.dimensionKey,summary:"Reviewed the financing assumptions.",criticalRisks:[],criteria:[{
    criterionKey:"runway",score:3,confidence:0.8,assessment:quote,evidenceIds:["q"],conflictingEvidenceIds:[],
    missingInformation:[],inference:false,
  }]};
  assert.equal(validateOutput(valid,input).criteria[0].score,3);
  const revise=patch=>validateOutput({...valid,criteria:[{...valid.criteria[0],...patch}]},input);
  assert.throws(()=>revise({assessment:"Cash runway is 18 months."}),{code:"vc_screening_business_mismatch"});
  for(const score of ["",false,"4"])assert.throws(()=>revise({score}),{code:"vc_screening_output_schema_invalid"});
});
