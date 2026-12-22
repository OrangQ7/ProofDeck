import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import Database from "better-sqlite3";
import {VcAnalystService} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";

const ask={mode:"ask",locale:"en",question:"What was the revenue?"};
const changed={code:"analysis_evidence_changed",statusCode:409};
async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),"proofdeck-cache-"));
  const path=join(dir,"test.sqlite");
  const db=new Database(path),other=new Database(path);
  t.after(async()=>{other.close();db.close();await rm(dir,{recursive:true,force:true});});
  db.exec(`CREATE TABLE deal_materials(id,deal_id,current_version,deleted_at,ai_processing_allowed,storage_allowed,processing_status);
    CREATE TABLE source_versions(id,deal_material_id,version);
    CREATE TABLE evidence_items(id,source_version_id,block_index,supersedes_id,location_type,location_value,quoted_text);
    CREATE TABLE audit(note);
    INSERT INTO deal_materials VALUES ('a','one',1,NULL,1,1,'ready'),('b','two',1,NULL,1,1,'ready');
    INSERT INTO source_versions VALUES ('a1','a',1),('a2','a',2),('b1','b',1);
    INSERT INTO evidence_items VALUES ('e1','a1',0,NULL,'page','1','Revenue was $12 million.'),
      ('e2','a2',0,NULL,'page','1','Revenue was $14 million.'),('e3','b1',0,NULL,'page','1','Revenue was $17 million.');`);
  const conflicts=[];
  const workspace={analysisEvidence(deal){
    const evidence=db.prepare(`SELECT e.id, dm.id materialId, sv.id sourceVersionId, 'report.txt' materialTitle,
      e.location_type locationType, e.location_value locationValue, e.quoted_text quotedText,
      dm.ai_processing_allowed aiProcessingAllowed, 'founder_claim' evidenceType
      FROM evidence_items e JOIN source_versions sv ON sv.id=e.source_version_id
      JOIN deal_materials dm ON dm.id=sv.deal_material_id WHERE dm.deal_id=?`).all(deal);
    return {evidence,conflicts};
  }};
  const config={provider:"openai",baseUrl:"https://mock.invalid/v1",apiKey:"fixture-only"};
  const service=new VcAnalystService(db,workspace,()=>config);
  const calls=[];
  const hooks={};
  t.mock.method(globalThis,"fetch",async(_url,options)=>{
    const body=JSON.parse(options.body), input=JSON.parse(body.messages[1].content);
    calls.push(input);
    if(hooks.fetch)await hooks.fetch(input);
    const content=input.findings
      ? {checks:[{index:0,verdict:"supported"}],complete:!hooks.partial}
      : {findings:[{kind:"answer",analysis:input.excerpts[0].text,verify:"Check the ledger.",sources:[{ref:"E1",whole:true}]}]};
    return Response.json({model:"gpt-6.2-sol",usage:{prompt_tokens:20,completion_tokens:10},
      choices:[{finish_reason:"stop",message:{content:JSON.stringify(content)}}]},{headers:{"x-request-id":"req_"+calls.length}});
  });
  return {db,other,calls,config,hooks,conflicts,workspace,review:(deal="one",query=ask)=>service.review(deal,query)};
}

test("Identical pending requests share one evidence read even above the retained input limit",async t=>{
  const {db,workspace,config,review}=await fixture(t);
  config.provider="local";
  db.exec(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<2500)
    INSERT INTO evidence_items SELECT 'row-'||n,'a1',n,NULL,'page','2','Subscription terms.' FROM seq`);
  const reads=t.mock.method(workspace,"analysisEvidence");
  const results=await Promise.all([review(),review(),review()]);
  assert.equal(results[0].total,2501);
  assert.deepEqual(results.map(r=>r.cache),["miss","shared","shared"]);
  assert.equal(reads.mock.callCount(),1);
  assert.equal((await review()).cache,"hit");
  assert.equal(reads.mock.callCount(),1);
});

test("Unrelated writes during and after generation reuse one author and one reviewer",async t=>{
  const {db,other,calls,review}=await fixture(t);
  const first=review();
  other.exec("UPDATE deal_materials SET current_version=2 WHERE id='b'");
  const concurrent=Array.from({length:9},()=>review());
  db.exec("INSERT INTO audit VALUES ('changed a task')");
  const results=await Promise.all([first,...concurrent]);
  assert.equal(results[0].reason,null);
  assert.equal(results.filter(r=>r.cache==="shared").length,9);
  assert.equal(results.flatMap(r=>r.receipts).length,2);
  assert.equal(results.flatMap(r=>r.traces).length,2);
  results[0].findings[0].sources[0].quote="modified";
  assert.equal(results[1].findings[0].sources[0].quote,"Revenue was $12 million.");
  for(const connection of [db,other]){
    connection.exec("INSERT INTO audit VALUES ('unrelated note')");
    const hit=await review("one",{...ask,question:" "+ask.question+" "});
    assert.equal(hit.cache,"hit");
    assert.equal(hit.findings[0].sources[0].quote,"Revenue was $12 million.");
    assert.deepEqual(hit.receipts,[]);assert.deepEqual(hit.traces,[]);
    assert.ok(!JSON.stringify(hit).includes("fixture-only"));
  }
  assert.equal(calls.length,2);
});

test("A changed version, locator, quote, readiness or grant cannot reuse an earlier answer",async t=>{
  const {db,other,calls,review}=await fixture(t);
  await review();
  other.exec("UPDATE deal_materials SET current_version=2 WHERE id='a'");
  assert.equal((await review()).findings[0].sources[0].sourceVersionId,"a2");
  db.exec("UPDATE evidence_items SET location_value='2' WHERE id='e2'");
  assert.equal((await review()).findings[0].sources[0].location,"2");
  other.exec("UPDATE evidence_items SET quoted_text='Revenue was $18 million.' WHERE id='e2'");
  assert.equal((await review()).findings[0].analysis,"Revenue was $18 million.");
  assert.equal(calls.length,8);
  db.exec("UPDATE deal_materials SET processing_status='pending' WHERE id='a'");
  assert.equal((await review()).reason,"empty");
  other.exec("UPDATE deal_materials SET processing_status='ready',ai_processing_allowed=0 WHERE id='a'");
  const blocked=await review();
  assert.equal(blocked.reason,"empty");
  assert.deepEqual(blocked.matches,[]);assert.deepEqual(blocked.findings,[]);
  assert.equal(calls.length,8);
  other.exec("UPDATE deal_materials SET ai_processing_allowed=1 WHERE id='a'");
  assert.equal((await review()).cache,"miss");
  other.exec("UPDATE deal_materials SET storage_allowed=0 WHERE id='a'");
  assert.equal((await review()).reason,"empty");
});

test("Revocation stops shared work before review and before releasing an approved result",async t=>{
  const {other,calls,hooks,review}=await fixture(t);
  for(const duringReview of [false,true]){
    other.exec("UPDATE deal_materials SET ai_processing_allowed=1 WHERE id='a'");
    hooks.fetch=async input=>{
      if(Boolean(input.findings)===duringReview){
        await Promise.resolve();
        other.exec("UPDATE deal_materials SET ai_processing_allowed=0 WHERE id='a'");
      }
    };
    await Promise.all([assert.rejects(review(),changed),assert.rejects(review(),changed)]);
    assert.equal((await review()).reason,"empty");
    assert.equal(calls.length,duringReview?3:1);
  }
});

test("Restoring access cannot revive a previously revoked in-flight answer",async t=>{
  const {other,calls,hooks,review}=await fixture(t);
  const hold=Promise.withResolvers();
  hooks.fetch=()=>hold.promise;
  const obsolete=assert.rejects(review(),changed);
  other.exec("UPDATE deal_materials SET ai_processing_allowed=0 WHERE id='a'");
  assert.equal((await review()).reason,"empty");
  other.exec("UPDATE deal_materials SET ai_processing_allowed=1 WHERE id='a'");
  hooks.fetch=undefined;
  const next=review();
  hold.resolve();
  await obsolete;
  assert.equal((await next).cache,"miss");
  assert.equal((await review()).cache,"hit");
  assert.equal(calls.length,3);
});

test("A resolved disagreement invalidates cached analysis and the prepared financial ledger",async t=>{
  const {db,config,conflicts,review}=await fixture(t);
  config.provider="local";
  db.exec("UPDATE deal_materials SET deal_id='one'; UPDATE evidence_items SET quoted_text='FY2025 Revenue: $12 million.' WHERE id='e1'; UPDATE evidence_items SET quoted_text='FY2025 Revenue: $17 million.' WHERE id='e3'");
  assert.equal((await review()).differences.length,1);
  conflicts.push({metricKey:"revenue",conflictKind:"value_mismatch",status:"resolved",
    members:["e1","e3"].map(id=>({evidence:[{id}]}))});
  db.exec("INSERT INTO audit VALUES ('closed conflict')");
  assert.equal((await review()).differences.length,0);
  conflicts[0].status="open";
  db.exec("INSERT INTO audit VALUES ('reopened conflict')");
  assert.equal((await review()).differences.length,1);
});

test("Deal, locale, configuration and expiry remain isolated; partial reviews are never stored",async t=>{
  const {config,hooks,review}=await fixture(t);
  const now=Date.now();
  const clock=t.mock.method(Date,"now",()=>now);
  assert.equal((await review()).cache,"miss");
  assert.equal((await review("two")).findings[0].analysis,"Revenue was $17 million.");
  assert.equal((await review("one",{...ask,locale:"zh"})).cache,"miss");
  assert.equal((await review()).cache,"hit");
  clock.mock.mockImplementation(()=>now+600001);
  assert.equal((await review()).cache,"miss");
  config.apiKey="different-key";
  hooks.partial=true;
  for(let i=0;i<2;i++){
    const result=await review();
    assert.equal(result.partial,true);assert.equal(result.cache,"miss");
  }
  hooks.partial=false;
  hooks.fetch=()=>{config.provider="local";};
  await assert.rejects(review(),changed);
  assert.equal((await review()).reason,"offline");
});
test("A cohort correction invalidates the analyst cache even if ID, page and quantity stay fixed", async t=>{
  const {other,calls,review}=await fixture(t);
  const query={...ask,question:"How many accounts are active?"};
  const change=other.prepare("UPDATE evidence_items SET quoted_text=? WHERE id='e1'");
  change.run("There are 61 paying accounts.");
  assert.equal((await review("one",query)).cache,"miss");
  assert.equal((await review("one",query)).cache,"hit");
  change.run("There are 61 trial accounts.");
  const corrected=await review("one",query);
  assert.equal(corrected.cache,"miss");
  assert.equal(corrected.findings[0].analysis,"There are 61 trial accounts.");
  assert.equal(calls.length,4);
});
