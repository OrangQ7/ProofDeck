import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { CLAIM_EXTRACTOR_VERSION, VcClaimService } from "../apps/gateway/src/modules/vc-screening/claim-service.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";
import { gateSummary } from "../apps/vc-web/src/judgment-display.ts";

const actor = "Seed analyst";
async function oldLibrary(t) {
  const dir = await mkdtemp(join(tmpdir(), "proofdeck-upgrade-"));
  let app = await buildServer(dir);
  const db = new Database(join(dir,"vc-web.sqlite"));
  t.after(async () => {
    db.close();
    await app?.close();
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  });
  const call = async (url,payload,method=payload ? "POST" : "GET") => {
    const res = await app.inject({url,method,payload,headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.ok(res.statusCode < 300, url+" "+res.body.slice(0,200));
    return res.body ? res.json() : null;
  };
  const add = async (name, third=false) => {
    const {dealId} = await call("/v1/vc/companies",{name,actor,stage:"Seed",sector:"B2B SaaS"});
    const root = "/v1/vc/deals/" + dealId;
    const amounts = third ? ["4,800,000","1,200,000","900,000"] : ["4,800,000","1,200,000"];
    for (const amount of amounts) {
      const text = "November 2026 ARR: USD "+amount+".";
      await call(root+"/materials",{filename:"Schedule-"+amount[0]+".md",uploadedBy:actor,contentBase64:Buffer.from(text).toString("base64")});
    }
    await call(root+"/claims/analyze",{actor});
    await call(root+"/dd-requests/sync",{});
    await call(root+"/dd-risks/import",{});
    const dd = await call(root+"/dd-workflow");
    const item = dd.requests.find(r=>r.source==="conflict");
    const risk = dd.risks.find(r=>r.sourceKey?.endsWith(item.itemKey.slice(9)));
    assert.ok(item && risk);
    assert.equal(dd.riskGate.gate,"blocked");
    const old = (await call(root+"/workspace")).evidence.find(e=>e.quotedText.includes("4,800,000"));
    // Reproduce the old database shape: an opportunity paragraph linked to
    // a deterministic ARR claim. The real filing and test DB are isolated.
    db.prepare("UPDATE evidence_items SET quoted_text=? WHERE id=?").run("November 2026 pipeline ARR: USD 4,800,000.", old.id);
    db.prepare("UPDATE vc_runtime_meta SET value='2026-12-17-financial-scope-14' WHERE key='claims_extractor_version'").run();
    const workflow = () => call(root+"/dd-workflow");
    const patch = body => call("/v1/vc/dd-requests/"+item.id,body,"PATCH");
    return {dealId,root,workflow,item,risk,patch,old};
  };
  const restart = async () => {await app.close(); app=await buildServer(dir);};
  const logs = () => db.prepare("SELECT * FROM audit_events WHERE action='dd.requests_reconciled'").all();
  return {db,call,add,restart,logs};
}

test("Upgrade retires a bad comparison and its unsent draft while preserving the reviewer gate and audit",async t=>{
  const {db,call,add,restart,logs}=await oldLibrary(t);
  const {root,workflow,item,risk,old}=await add("Harbor Test");
  await restart();
  const state=await workflow();
  assert.equal(db.prepare("SELECT value FROM vc_runtime_meta WHERE key='claims_extractor_version'").pluck().get(),CLAIM_EXTRACTOR_VERSION);
  assert.equal(state.requests.find(r=>r.id===item.id).status,"not_applicable");
  assert.equal(state.risks.find(r=>r.id===risk.id).falsePositiveEligible,true);
  assert.equal(state.risks.find(r=>r.id===risk.id).excludedFromGate,false);
  assert.equal(state.riskGate.gate,"blocked");
  const ws=await call(root+"/workspace");
  assert.equal(ws.conflicts.length,0);
  assert.ok(ws.evidence.some(e=>e.id===old.id && e.quotedText.includes("pipeline")));
  const facts=(await call(root+"/claim-intelligence")).claims.filter(c=>c.metricKey==="arr");
  assert.deepEqual(facts.map(c=>c.normalizedValueNumeric),[1200000]);
  assert.match(gateSummary(state,true).blockers[0],/历史疑点待复核/);
  const memo=buildMarkdownMemo("en",ws,null,(await call(root+"/valuation")).output,await call(root+"/diagnostics"),state,null,await call(root+"/valuation-draft"));
  assert.match(memo,/Closed source conflict pending review/);
  assert.equal(logs().length,1);
  assert.deepEqual(JSON.parse(logs()[0].after_value).closed,[item.id]);
  await restart();
  assert.equal(logs().length,1);
  await call(root+"/risk-reviewer",{reviewer:"Reviewer",assignedBy:actor,reason:"Authorised review"},"PUT");
  await call("/v1/vc/dd-risks/"+risk.id+"/reviews",{action:"exclude",reviewer:"Reviewer",reason:"Opportunity only",evidenceIds:[old.id]});
  assert.equal((await workflow()).riskGate.gate,"clear");
});

test("Upgrade leaves analyst notes, sent requests and human records intact and refreshes surviving totals",async t=>{
  const {add,db,restart,logs,call}=await oldLibrary(t);
  const edited=await add("Wold Ops");
  await edited.patch({note:"Check the signed ledger on Monday."});
  const sent=await add("Kite Systems");
  await sent.patch({status:"requested",note:"Already sent"});
  const live=await add("Barton Cloud",true);
  const original = db.prepare("SELECT * FROM vc_dd_requests WHERE id=?");
  const before=[original.get(sent.item.id),original.get(edited.item.id)];
  const human=db.prepare("SELECT id FROM claims WHERE deal_id=? AND normalized_value_numeric=1200000").get(edited.dealId);
  db.prepare("UPDATE claims SET extraction_method='manual',source_fingerprint=NULL,claim_text='Analyst record',metric_key=NULL WHERE id=?").run(human.id);
  await restart();
  assert.deepEqual([original.get(sent.item.id),original.get(edited.item.id)],before);
  assert.deepEqual(db.prepare("SELECT claim_text,extraction_method,metric_key FROM claims WHERE id=?").get(human.id),
    {claim_text:"Analyst record",extraction_method:"manual",metric_key:null});
  await call(edited.root+"/dd-requests/sync",{});
  assert.equal(original.get(edited.item.id).note,"Check the signed ledger on Monday.");
  const current=await live.workflow();
  const checked=current.requests.find(r=>r.id===live.item.id);
  assert.equal(checked.status,"not_requested");
  assert.match(checked.titleEn,/Schedule 1 reports USD 1\.2M/);
  assert.match(checked.titleEn,/Schedule 9 reports USD 900K/);
  assert.doesNotMatch(checked.titleEn+" "+checked.titleZh,/Schedule[- ]4|4,800,000|4\.8M/);
  assert.equal(current.riskGate.gate,"blocked");
  assert.equal(current.risks.find(r=>r.id===live.risk.id).falsePositiveEligible,false);
  assert.deepEqual(logs().map(log=>JSON.parse(log.after_value).refreshed),[[live.item.id]]);
});

test("If reconciliation fails, the deal keeps its previous figures and can retry the upgrade",async t=>{
  const {add,db,restart}=await oldLibrary(t);
  const {dealId}=await add("Helm Labs");
  const claims=new VcClaimService(db);
  assert.throws(()=>claims.reextractIfStale("system-reextract",()=>{throw Error("interrupted")}),/interrupted/);
  const active = () => db.prepare("SELECT count(*) FROM claims WHERE deal_id=? AND normalized_value_numeric=4800000 AND disabled_at IS NULL").pluck().get(dealId);
  assert.equal(active(),1);
  await restart();
  assert.equal(active(),0);
});
