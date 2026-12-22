import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {buildServer} from "../apps/gateway/scripts/vc-web-server.ts";
import {extractAllClaimFields} from "../apps/gateway/src/modules/vc-screening/claim-service.ts";

const facts=(text,key)=>extractAllClaimFields(text).filter(f=>f.metricKey===key)
  .map(f=>[f.normalizedValueNumeric,f.periodLabel]);

test("Customer shares, non-renewals and net additions cannot replace a closing count",()=>{
  const count=text=>facts(text,"customer_count");
  for(const text of ["5家客户占收入58%。","5家客户未续约。","新增5位客户。","We added 5 customers.",
    "5 customers make up 58% of revenue.","5 customers failed to renew.","Net additions of 5 customers."])
    assert.deepEqual(count(text),[],text);
  for(const text of ["2026年11月客户总数从200家增长至212家。","November 2026: customer count increased by 5 to 212.",
    "November 2026: 5 customers failed to renew, 212 customers remained.","2026年11月客户数212家，其中5家客户占收入58%。"])
    assert.deepEqual(count(text),[[212,"2026-11"]],text);
});

test("A monthly comparison is separate from the accumulated and incremental amounts",()=>{
  const revenue=text=>facts(text,"revenue");
  assert.deepEqual(revenue("2026年11月累计营收480万元，当月营收120万元。"),[[1200000,"2026-11"]]);
  assert.deepEqual(revenue("2026年11月营业收入120万元，今年累计收入480万元。"),[[1200000,"2026-11"],[4800000,"2026-YTD11"]]);
  assert.deepEqual(revenue("November 2026 YTD revenue GBP 4.8m, monthly revenue GBP 1.2m."),[[4800000,"2026-YTD11"],[1200000,"2026-11"]]);
  assert.deepEqual(revenue("For the eleven months ended November 30, 2026, revenue was USD 4.8 million."),[[4800000,"2026-11-11M"]]);
  assert.deepEqual(revenue("2026年11月营收增加120万元。"),[]);
  assert.deepEqual(revenue("2026年11月营业收入同比增加120万元至210万元。"),[[2100000,"2026-11"]]);
  assert.deepEqual(revenue("November 2026 revenue GBP 1.2 million, cumulative users 20,000."),[[1200000,"2026-11"]]);
});

test("A spelled-out negative and parenthesized loss keep their sign and unit",()=>{
  for(const text of ["2026年11月净利润为负120万元。","2026年11月净利润为负人民币120万元。","2026年11月净利润为（120）万元。",
    "November 2026 net income was negative GBP 1.2 million.","November 2026 net income GBP (1.2 million)."])
    assert.deepEqual(facts(text,"net_income"),[[-1200000,"2026-11"]],text);
});

test("Upload through risk import compares only the same measurement and retains a real sign conflict",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"pd-claims9-"));
  const server=await buildServer(dir);
  t.after(async()=>{await server.close();await rm(dir,{recursive:true,force:true})});
  const actor="Claims QA";
  const send=async(path,payload)=>{
    const r=await server.inject({url:"/v1/vc/"+path,method:payload?"POST":"GET",payload,
      headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.ok(r.statusCode>=200&&r.statusCode<300,path+" "+r.statusCode);
    return r.json();
  };
  for(const [name,deck,note,expected] of [
    ["Opal","2026年11月5家客户占收入58%。","2026年11月客户总数为212家。",0],
    ["Indigo","November 2026: We added 5 customers.","November 2026: 212 customers.",0],
    ["Ruby","November 2026 YTD revenue GBP 4.8m, monthly revenue GBP 1.2m.","November 2026 revenue GBP 1.2m.",0],
    ["Grey","2026年11月净利润为负120万元。","2026年11月净亏损120万元。",0],
    ["Jade","2026年11月净利润为负120万元。","2026年11月净利润120万元。",1],
    ["Topaz","2026年11月累计营收480万元，当月营收120万元。","2026年11月营业收入90万元。",1],
  ]){
    const {dealId}=await send("companies",{name,stage:"Seed",actor});
    const call=(path,body)=>send("deals/"+dealId+"/"+path,body);
    for(const [filename,text] of [["Deck.md",deck],["Finance.md",note]]){
      const upload=await call("materials",{filename,contentBase64:Buffer.from(text).toString("base64"),uploadedBy:actor});
      assert.equal(upload.processingStatus,"ready");
      await call("claims/analyze",{actor});
    }
    await call("dd-requests/sync",{});
    await call("dd-risks/import",{});
    const workspace=await call("workspace"),workflow=await call("dd-workflow");
    assert.equal(workspace.conflicts.length,expected,name);
    assert.equal(workflow.requests.filter(r=>r.source==="conflict").length,expected,name);
    assert.equal(workflow.risks.length,expected,name);
    assert.equal(workflow.riskGate.gate,expected?"blocked":"clear",name);
    if(name==="Topaz") assert.deepEqual(workspace.conflicts[0].members.map(m=>m.normalizedValueNumeric).sort((a,b)=>a-b),[900000,1200000]);
  }
});
