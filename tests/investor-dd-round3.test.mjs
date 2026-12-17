import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { draftCandidates } from "../apps/gateway/src/modules/vc-screening/valuation-draft-service.ts";
import { buildDefaultDecisionModel } from "../apps/gateway/src/modules/vc-screening/decision-portfolio-engine.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";

const actor = "QA Analyst";
async function newDeal(t, name) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-round2-dd-"));
  const server = await buildServer(dir);
  t.after(async () => {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  });
  async function req(url, payload, method = payload ? "POST" : "GET", expected) {
    const r = await server.inject({ url, payload, method,
      headers: { "x-proofdeck-client": "vc-web", "x-proofdeck-actor": actor } });
    if (expected) assert.equal(r.statusCode, expected, r.body.slice(0, 240));
    else assert.ok(r.statusCode < 300, url + " " + r.statusCode + " " + r.body.slice(0, 260));
    return r.body ? r.json() : undefined;
  }
  const { dealId } = await req("/v1/vc/companies",
    { name, actor, stage: "Seed", sector: "B2B SaaS", geography: "United Kingdom", source: "direct" });
  const root = "/v1/vc/deals/" + dealId;
  const call = (path, payload, method, expected) => req(root + path, payload, method, expected);
  const upload = async (filename, txt, materialId) => {
    const out = await call("/materials", { filename, materialId, contentBase64: Buffer.from(txt).toString("base64"), uploadedBy: actor });
    await call("/claims/analyze", { actor });
    return out;
  };
  const workspace = () => call("/workspace");
  const dd = () => call("/dd-workflow");
  const draft = () => call("/valuation-draft");
  const memo = async (locale = "en") => {
    const [ws, valuation, diag, state, assumptions] = await Promise.all([workspace(), call("/valuation"), call("/diagnostics"), dd(), draft()]);
    return buildMarkdownMemo(locale, ws, null, valuation.output, diag, state, null, assumptions);
  };
  const putField = (field, values, expected) => call("/valuation-draft/fields/" + field, { author: actor, ...values }, "PUT", expected);
  const verifyEvidence = (id) => req("/v1/vc/evidence/" + id + "/revise", { actor, reason: "Compared with signed ledger", evidenceType: "verified_fact" });
  const scenario = async () => {
    const left = await upload("Investment deck.md", "October 2026 ARR: GBP 1,560,000.");
    const right = await upload("Bookkeeper export.md", "October 2026 ARR: GBP 1,140,000.");
    const { conflicts, evidence } = await workspace();
    const conflict = conflicts.find(c => c.metricKey === "arr");
    assert.ok(conflict, JSON.stringify(conflicts));
    await call("/dd-requests/sync", {});
    await call("/dd-risks/import", {});
    const state = await dd();
    const item = state.requests.find(r => r.itemKey === "conflict:" + conflict.id);
    const risk = state.risks.find(r => r.sourceKey?.endsWith(conflict.id));
    assert.ok(item && risk);
    return { left, right, item, risk, conflict, rightId: evidence.find(e => e.materialId === right.id).id };
  };
  return { call, req, upload, workspace, dd, draft, memo, putField, verifyEvidence, scenario };
}


const q = (years, values, extra={}) => ({
  unit:"thousands", currency:"GBP", years,
  revenueLines:[{label:"Recognised subscription revenue",type:"subscription",values}],
  reportedArr:{},reportedEbitda:{},ebitdaAdjustments:[],
  salesCapacity:{quotaCarryingReps:null,targetArr:null,targetYear:null,newArrPerRepBenchmark:null},
  ...extra,
});
const plan = (extra={}) => ({useOfFunds:"Rollout to the second market.",milestones:[],fundSupport:[],exitOptions:[],...extra});

test("latest-first accounts keep forward year-on-year growth, and a gap is not treated as a single year", async t => {
  const {call}=await newDeal(t,"Bent Finch Compliance Ltd");
  const {output}=await call("/revenue-quality",q(["2026","2025","2023"],{"2026":1500,"2025":1000,"2023":640}),"PUT");
  const byYear = Object.fromEntries(output.years.map(x=>[x.year,x]));
  assert.equal(byYear["2026"].growthPct,50);
  assert.equal(byYear["2025"].growthPct,null);
  assert.equal(byYear["2023"].growthPct,null);
});

test("recognised annual subscriptions and year-end run rate do not establish a severe risk", async t => {
  const {call,dd}=await newDeal(t,"West Quartz Billing Ltd");
  const {output}=await call("/revenue-quality",q(["2025"],{"2025":1000},{reportedArr:{"2025":1800}}),"PUT");
  const row=output.findings.find(f=>f.code==="arr_includes_non_recurring");
  assert.equal(row?.severity,"info");
  assert.match(row.detailEn,/run rate/i);
  assert.doesNotMatch(row.detailEn,/Subscription-only ARR:/);
  await call("/dd-risks/import",{});
  assert.equal((await dd()).riskGate.gate,"clear");
});

test("revenue quality compares actual ARR lines only on the same reporting period and currency", async t => {
  const {call,upload}=await newDeal(t,"Siltbridge Controls Ltd");
  await upload("EUR prospectus.md","FY2025 ARR: EUR 1,500,000.");
  await upload("August trading update.md","August 2025 ARR: GBP 610,000.");
  await upload("Previous financial year.md","FY2024 ARR: GBP 480,000.");
  const input=q(["2025"],{"2025":900},{reportedArr:{"2025":900}});
  let {output}=await call("/revenue-quality",input,"PUT");
  assert.equal(output.findings.filter(f=>f.code==="summary_table_arr_mismatch").length,0);
  await upload("GBP full-year briefing.md","FY2025 ARR: GBP 720,000.");
  ({output}=await call("/revenue-quality",input,"PUT"));
  assert.equal(output.findings.filter(f=>f.code==="summary_table_arr_mismatch").length,1);
  ({output}=await call("/revenue-quality",{...input,reportedArr:{}},"PUT"));
  assert.equal(output.findings.filter(f=>f.code==="summary_table_arr_mismatch").length,0,"subscription revenue must not fill the missing ARR line");
});

test("sales capacity neither invents a one-year target nor recommends negative new reps", async t => {
  const {call}=await newDeal(t,"Field Aspen AI Ltd");
  const source=q(["2025"],{"2025":1200},{reportedArr:{"2025":1200}});
  const withT=(targetArr,targetYear)=>({...source,salesCapacity:{quotaCarryingReps:5,targetArr,targetYear,newArrPerRepBenchmark:200}});
  let {output}=await call("/revenue-quality",withT(900,"2027"),"PUT");
  assert.equal(output.salesCapacity?.repsNeeded,0);
  assert.equal(output.salesCapacity?.newArrNeeded,0);
  ({output}=await call("/revenue-quality",withT(1800,null),"PUT"));
  assert.equal(output.salesCapacity,null);
  ({output}=await call("/revenue-quality",withT(1800,"2027"),"PUT"));
  assert.equal(output.salesCapacity?.years,2);
  assert.equal(output.salesCapacity?.perRepPerYear,60);
});

test("IC readiness requires measurable dated milestones, not just the names of three actions",async t=>{
  const {call,dd,memo}=await newDeal(t,"Coppice Gate Supply Ltd");
  const names=["Build connectors","Hire customer success","Open Channel B"];
  await call("/ic-plan",plan({milestones:names.map(milestone=>({milestone,metric:"",targetDate:""}))}),"PUT");
  assert.equal((await dd()).icReadiness.components.find(c=>c.key==="growth").status,"partial");
  await call("/ic-plan",plan({milestones:names.map((milestone,i)=>({milestone,metric:i+1+" completed installations",targetDate:"2027-06-30"}))}),"PUT");
  assert.equal((await dd()).icReadiness.components.find(c=>c.key==="growth").status,"complete");
});

test("the exported committee memo includes the approved analyst plan and labels unverified exit hypotheses",async t=>{
  const {call,memo}=await newDeal(t,"Green Braid Automation Ltd");
  await call("/ic-plan",plan({useOfFunds:"Run the coastal migration pilot",
    milestones:[{milestone:"Install at five sites",metric:"5 signed acceptance notices",targetDate:"2027-09-30"}],
    fundSupport:["Introduce three potential channel partners"],
    exitOptions:[{route:"strategic",name:"A channel partner",rationale:"No buyer interest has been tested",verified:false}]}),"PUT");
  const en=await memo("en"), zh=await memo("zh");
  for(const m of [en,zh]){
    assert.match(m,/Run the coastal migration pilot/);
    assert.match(m,/5 signed acceptance notices/);
    assert.match(m,/2027-09-30/);
    assert.match(m,/Introduce three potential channel partners/);
    assert.match(m,/A channel partner/);
  }
  assert.match(en,/A channel partner.*Unverified/i);
  assert.match(zh,/A channel partner.*未核实/);
});

test("bring-to-IC writes the adopted valuation comparison into exports but withdraws stale comparisons",async t=>{
  const {call,putField,memo,upload,draft}=await newDeal(t,"Cedar Lane Operations Ltd");
  await call("/valuation-draft/sources",{project:true});
  await putField("arr",{action:"assume",amount:1000000,currency:"GBP"});
  await putField("multiple",{action:"assume",amount:6,basis:"ev"});
  await putField("netCash",{action:"assume",amount:500000,currency:"GBP"});
  await putField("preMoney",{action:"confirm",amount:8000000,currency:"GBP"});
  assert.equal((await draft()).ready,true);
  assert.doesNotMatch(await memo(),/Confirmed valuation scenario/);
  const approved=await call("/valuation-draft/approve",{author:actor});
  assert.equal(approved.approval.scenarios.find(s=>s.adopted).value,6500000);
  assert.match(await memo(),/Confirmed valuation scenario/);
  assert.match(await memo(),/GBP 6,500,000/);
  await putField("multiple",{action:"assume",amount:7,basis:"ev"});
  assert.equal((await draft()).approval.stale,true);
  const stale=await memo();
  assert.doesNotMatch(stale,/GBP 6,500,000/);
  assert.match(stale,/needs re-confirmation/i);
});

test("a drafted right is not labelled secured until the corresponding term is agreed",async t=>{
  const {call,req,dd}=await newDeal(t,"Juniper Vault Plc");
  const term=await call("/term-asks",{termKey:"information_rights",description:"Send monthly management accounts"});
  await req("/v1/vc/term-asks/"+term.id,{status:"in_term_sheet"},"PATCH");
  assert.equal((await dd()).protections.find(x=>x.key==="information_rights").status,"in_draft");
  await req("/v1/vc/term-asks/"+term.id,{status:"agreed"},"PATCH");
  assert.equal((await dd()).protections.find(x=>x.key==="information_rights").status,"secured");
});

test("withdrawing one of two cited materials makes the joint judgment stale rather than quietly reusing the surviving quotation",async t=>{
  const {call,req,upload,workspace,verifyEvidence,scenario,dd,memo}=await newDeal(t,"Bridge Hazel Intelligence Ltd");
  const {item}=await scenario();
  const ledger=await upload("Audit bank notes.md","Only current signed subscriptions were included in the bank receipts.");
  const terms=await upload("Subscription term analysis.md","The eighteen-month prepaid mandate is allocated over the term.");
  const left=(await workspace()).evidence.find(x=>x.materialId===ledger.id);
  const right=(await workspace()).evidence.find(x=>x.materialId===terms.id);
  const certified=await verifyEvidence(left.id);
  await call("/judgment-notes",{subjectKey:item.itemKey,status:"verified",finding:"The two files jointly support the contemporaneous figure",verifiedValue:"GBP 1,140,000",
    evidenceIds:[certified.id,right.id],icImpact:"proceed_with_conditions",priceImpact:"revisit_price",drlItemId:item.id});
  assert.equal((await dd()).judgment.find(j=>j.key===item.itemKey).latest.independent,true);
  await req("/v1/vc/evidence/"+right.id+"/disable",{actor,reason:"The mandate is a superseded stand-in."});
  const state=(await dd()).judgment.find(j=>j.key===item.itemKey);
  assert.ok(state.latest.evidenceWithdrawn);
  assert.equal(state.history.length,1);
  const value=(await call("/valuation")).input.arrBasis;
  assert.equal(value.kind,"unverified_conflict");
  assert.match(await memo(),/no longer stands/);
});

test("only explicit valuation assumptions stay illustrative when an analyst adopts a quoted figure",async t=>{
  const {call,upload,putField,draft}=await newDeal(t,"Sandgrain Contracting Ltd");
  await upload("External pricing exercise.md","For this illustration we assume pre-money valuation: GBP 8,000,000.\n\nActual historical financing documents are unavailable.");
  await call("/valuation-draft/sources",{project:true});
  const candidate=(await draft()).fields.find(f=>f.key==="preMoney").candidates.find(c=>c.amount===8000000);
  assert.ok(candidate);
  await putField("preMoney",{action:"confirm",candidateId:candidate.id});
  assert.equal((await draft()).fields.find(f=>f.key==="preMoney").effective?.kind,"assumption");
});

test("decision starting probability responds to the real product_moat rubric dimension",()=>{
  const signal={overallScore:70,coveragePct:75,unresolvedRedFlags:0,conflictCount:0,publicLeadCount:0,verifiedEvidenceCount:1,totalEvidenceCount:3,notesText:"",dimScores:{product_moat:1}};
  const weak=buildDefaultDecisionModel(signal).tree;
  const strong=buildDefaultDecisionModel({...signal,dimScores:{product_moat:4}}).tree;
  for(const stage of ["earlyStage","crossChasm","massMarket"]){
    assert.ok(weak.stages[stage].product.probability<strong.stages[stage].product.probability);
    assert.equal(weak.stages[stage].team.probability,strong.stages[stage].team.probability);
  }
});
