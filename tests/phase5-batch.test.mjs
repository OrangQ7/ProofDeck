import { test } from "node:test";
import assert from "node:assert/strict";
import { ApiRequestError, vcApi } from "../apps/vc-web/src/api.ts";
import { planScreening, runScreeningBatch } from "../apps/vc-web/src/batch-screening.ts";

const deal = id => ({ id, companyName:id, stage:"Seed", sector:"SaaS" });
const eligible = { processingStatus:"ready", aiProcessingAllowed:true, storageAllowed:true };
const plan = ["A","B","C"].map(id => ({ deal:deal(id), status:"ready" }));
const config = { provider:"local", revision:"confirmed" };
const complete = (id,reused=false) => ({
  id:"run-"+id, dealId:id, status:"completed", modules:[{status:"completed",reused}]
});
const startScreening = async id => ({ id:"run-"+id });
const reportStatuses = () => {
  const rows = new Map();
  return { rows, report:row => rows.set(row.deal.id,row.status) };
};

test("Batch preview only checks file metadata for real, in-scope companies", async () => {
  const seen = [];
  const items = { A:[eligible], B:[], C:[eligible,{ ...eligible,processingStatus:"failed" }],
    D:[eligible,{...eligible,aiProcessingAllowed:false}], E:[{...eligible,storageAllowed:false}] };
  const rows = await planScreening({materials: async id => { seen.push(id); return {items:items[id]}; }},
    [deal("A"),deal("B"),deal("C"),deal("D"),deal("E"),deal("Sample [DEMO]"),
      {...deal("X"),stage:"Series B"},{...deal("Y"),sector:"硬件"},{...deal("Z"),model:"本地 · 回测导入"}]);
  assert.deepEqual(seen,["A","B","C","D","E"]);
  assert.deepEqual(rows.map(r=>r.status),["ready","empty","unread","restricted","restricted","sample","outside","outside","sample"]);
});

test("Batch posts the confirmed revision in sequence and reads only the new run",async t => {
  const requests=[];
  t.mock.method(globalThis,"fetch",async (path,init) => {
    requests.push(path);
    if (init.method==="POST") {
      assert.equal(JSON.parse(init.body).expectedRevision,config.revision);
      if (path.includes("/C/")) return Response.json({error:"vc_screening_active"},{status:409});
      return Response.json({id:"run-"+path.split("/")[4]},{status:202});
    }
    return Response.json(complete(path.at(-1),path.endsWith("B")));
  });
  const { rows, report } = reportStatuses();
  await runScreeningBatch(vcApi,[...plan,{deal:deal("D"),status:"outside"}],config,report,()=>false);
  assert.deepEqual(requests,["/v1/vc/deals/A/screening-runs","/v1/vc/screening-runs/run-A",
    "/v1/vc/deals/B/screening-runs","/v1/vc/screening-runs/run-B","/v1/vc/deals/C/screening-runs"]);
  assert.deepEqual([...rows.values()],["completed","reused","active"]);
});

test("A changed mode or lost start receipt blocks further submissions with no retry",async () => {
  for (const [error,status] of [[new ApiRequestError("server","",409,undefined,"stale_config"),"changed"],
    [new Error("unconfirmed"),"unknown"]]) {
    const starts=[];
    const {rows,report}=reportStatuses();
    await runScreeningBatch({startScreening:async id=>{starts.push(id);throw error;}},plan,config,report,()=>false);
    assert.deepEqual(starts,["A"]);
    assert.deepEqual([...rows.values()],[status,"stopped","stopped"]);
  }
});

test("A partial result is never marked completed and interrupts paid batches",async () => {
  const {rows,report}=reportStatuses();
  await runScreeningBatch({startScreening,screeningRun:async () => ({
    ...complete("A"),modules:[{status:"completed"},{status:"timed_out"}]
  })},plan,{...config,provider:"openai"},report,()=>false);
  assert.deepEqual([...rows.values()],["partial","stopped","stopped"]);
});

test("Stopping leaves the already running deal alone and starts no other deal",async () => {
  let stopped = false;
  const {rows,report}=reportStatuses();
  await runScreeningBatch({startScreening,screeningRun:async () => {
    stopped = true;
    return {...complete("A"),status:"running",modules:[{status:"running"}]};
  }},plan,config,report,()=>stopped);
  assert.deepEqual([...rows.values()],["submitted","stopped","stopped"]);
});

test("Server eligibility changes skip only that deal. A mismatched result stops the queue.",async () => {
  const {rows,report}=reportStatuses();
  await runScreeningBatch({
    startScreening:async id => {
      if (id === "A") throw new ApiRequestError("server","",409,undefined,"vc_screening_ineligible");
      return startScreening(id);
    },
    screeningRun:async () => complete("C")
  },plan,config,report,()=>false);
  assert.deepEqual([...rows.values()],["ineligible","unknown","stopped"]);
});
