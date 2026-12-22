import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import Database from "better-sqlite3";
import {buildServer} from "../apps/gateway/scripts/vc-web-server.ts";
import {VcCompanyWorkspaceService} from "../apps/gateway/src/modules/vc-screening/workspace-service.ts";
import {sameMemoSnapshot,loadMemoSnapshot} from "../apps/vc-web/src/memo-snapshot.ts";

async function setup(t){
  const directory=await mkdtemp(join(tmpdir(),"pd-snapshot-"));
  const server=await buildServer(directory);
  const db=new Database(join(directory,"vc-web.sqlite"));
  t.after(async()=>{db.close();await server.close();await rm(directory,{recursive:true,force:true,maxRetries:3})});
  const actor="Analyst";
  async function request(url,method="GET",payload,status=200){
    const response=await server.inject({url,method,payload,headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.equal(response.statusCode,status,url+" "+response.body.slice(0,120));
    if(url.endsWith("/memo-snapshot"))assert.equal(response.headers["cache-control"],"no-store");
    return response.json();
  }
  const company=await request("/v1/vc/companies","POST",{actor,stage:"Seed",name:"Fictional Greenfield"},201);
  const dealId=company.dealId;
  const call=(route,...rest)=>request("/v1/vc/deals/"+dealId+"/"+route,...rest);
  const save=(draft,expectedDraft,status=200)=>call("follow-up","PUT",{draft,expectedDraft},status);
  const read=()=>call("memo-snapshot");
  return {db,dealId,call,save,read};
}

test("The memo reads one database revision when another connection commits halfway through",async t=>{
  const {read,save,dealId,db}=await setup(t);
  await save("Approved version A",null);
  const original=await read();
  let changed=false;
  const company=VcCompanyWorkspaceService.prototype.company;
  t.mock.method(VcCompanyWorkspaceService.prototype,"company",function(id){
    const result=company.call(this,id);
    if(id===dealId&&!changed){
      db.transaction(()=>{
        db.prepare("UPDATE web_followup SET draft=? WHERE deal_id=?").run("Approved version B",id);
        db.prepare("UPDATE deals SET requested_check_size=? WHERE id=?").run(320000,id);
      })();
      changed=true;
    }
    return result;
  });
  const during=await read();
  assert.ok(changed);
  assert.equal(during.followup,"Approved version A");
  assert.ok(sameMemoSnapshot(original,during));
  const after=await read();
  assert.equal(after.followup,"Approved version B");
  assert.equal(after.workspace.deal.requestedCheckSize,320000);
  assert.equal(after.valuation.input.investmentAmount,0.32);
  assert.equal(after.waterfall.input.investmentAmount,0.32);
  assert.equal(sameMemoSnapshot(during,after),false);
});
test("Two writers cannot silently overwrite, resurrect or empty the founder question",async t=>{
  const {save,call,read}=await setup(t);
  assert.equal((await call("follow-up")).draft,null);
  await save("Check receipts",null);
  assert.equal((await save("First draft",null,409)).error,"vc_followup_stale");
  await save("Check receipts",null);
  await save("Match receipts to invoices","Check receipts");
  assert.equal((await save("","Check receipts",409)).error,"vc_followup_stale");
  assert.equal((await read()).followup,"Match receipts to invoices");
  await save("","Match receipts to invoices");
  await save("Stale version","Match receipts to invoices",409);
  await save("Malformed comparison",{},400);
  assert.equal((await read()).followup,"");
});
test("Preview uses a single request and never falls back to individually cached sections",async t=>{
  const {dealId,read}=await setup(t);
  const memoSnapshot=t.mock.fn(read);
  const blocked=t.mock.fn(()=>{throw Error("Unexpected fallback")});
  const result=await loadMemoSnapshot(dealId,{memoSnapshot,valuation:blocked,companyWorkspace:blocked});
  assert.ok(result.workspace.deal.id===dealId);
  assert.equal(memoSnapshot.mock.callCount(),1);
  assert.equal(blocked.mock.callCount(),0);
  await assert.rejects(loadMemoSnapshot("different",{memoSnapshot}),/memo_deal_mismatch/);
});
