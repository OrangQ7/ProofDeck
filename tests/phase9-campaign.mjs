// Run from the repository with PROOFDECK_PUBLIC_PDFS set and the offline
// preload enabled. A failed assertion stops the sequence, never skips a round.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { version } from "../scripts/version.mjs";
import { buildServer } from "../apps/gateway/scripts/vc-web-server.ts";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import { buildMarkdownMemo } from "../apps/vc-web/src/components/IcMemoModal.tsx";
import { checkPublicPairs } from "./phase9-public-pairs.mjs";

assert.ok(process.execArgv.some(s=>s.endsWith("phase3-offline.cjs")) && process.env.PROOFDECK_PUBLIC_PDFS,
  "Use the network-disabled test preload and the eight pinned public filings.");
const manifest=await readFile(new URL("../apps/gateway/eval/public-analyst.ts",import.meta.url),"utf8");
const documents=[...manifest.matchAll(/"([^"\n]+\.pdf)"\s*:\s*"([a-f0-9]{64})"/g)];
assert.equal(documents.length,8);
const build=version().id;
const actor="Offline reviewer";
const issuers=["GitLab","Li_Auto","Hesai","CrowdStrike","a-"];
const modes=["ask","challenge","thesis","crosscheck"];
const searchTerms=["closing cash","vehicle margin","lidar shipments","operating income","noncash shares"];
const money=n=>n.toLocaleString("en-US");
const round2=n=>Math.round(n*100)/100;
const memo=(s,language)=>buildMarkdownMemo(language,s.workspace,s.workspace.runs[0]??null,s.valuation.output,
  s.diagnostics,s.workflow,null,s.draft,s.decision);
async function asSheet(line){
  const book=new ExcelJS.Workbook();
  book.addWorksheet("Monthly").getCell("A1").value=line;
  return Buffer.from(await book.xlsx.writeBuffer());
}

async function runRound(index,app) {
  const issuer=index%5, prefix=issuers[issuer], variant=Math.floor(index/5);
  const locale=index%2?"en":"zh", uk=Boolean(index%2);
  let requests=0;
  async function api(path,payload,method=payload?"POST":"GET",status){
    requests++;
    const res=await app.inject({method,url:"/v1/vc/"+path,payload,
      headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":actor}});
    assert.ok(status?res.statusCode===status:res.statusCode>=200&&res.statusCode<300,
      method+" "+path+" "+res.statusCode+" "+res.body.slice(0,140));
    return res.body ? res.json() : null;
  }
  assert.equal((await api("runtime-config")).provider,"local");
  assert.equal((await api("dashboard")).items.length,0);
  async function project(name,cheque){
    const {dealId}=await api("companies",{name,actor,stage:"Seed",sector:"B2B SaaS",requestedCheckSize:cheque});
    const call=(path,...args)=>api("deals/"+dealId+"/"+path,...args);
    const upload=async(filename,content,materialId)=>{
      const material=await call("materials",{filename,materialId,uploadedBy:actor,
        contentBase64:Buffer.from(content).toString("base64")});
      assert.equal(material.processingStatus,"ready",filename);
      return material;
    };
    return {dealId,call,upload};
  }

  // A fresh public document import in each round, also reversing filing order.
  const listed=await project(prefix);
  const files=documents.filter(([,name])=>name.startsWith(prefix));
  if (variant%2) files.reverse();
  for(const [,filename,sha] of files){
    const bytes=await readFile(join(process.env.PROOFDECK_PUBLIC_PDFS,filename));
    assert.equal(createHash("sha256").update(bytes).digest("hex"),sha);
    await listed.upload(filename,bytes);
  }
  const workspace=await listed.call("workspace");
  const pool=passages(workspace.evidence);
  checkPublicPairs(prefix,pool);
  const mode=files.length===1 && variant===3 ? "ask":modes[variant];
  const query={mode,locale,question:mode==="ask"?(variant===3?"cash flow and margins":searchTerms[issuer]):""};
  const first=await listed.call("analysis",query);
  const repeat=await listed.call("analysis",query);
  for (const result of [first,repeat]) {
    assert.equal(result.engine,"local"); assert.equal(result.reason,"offline");
    assert.equal(result.receipts.length,0);
    assert.ok(result.matches.length>0);
    for(const source of [...result.matches,...(result.diligence??[]).flatMap(d=>d.sources)]){
      const passage=pool.find(p=>p.item.id===source.evidenceId && p.item.sourceVersionId===source.sourceVersionId);
      assert.ok(passage && passage.item.quotedText.replace(/\s+/g," ").includes(source.quote),"Unbound quotation");
    }
  }
  assert.deepEqual(repeat.matches,first.matches);
  const firstSource=first.matches.find(s=>s.locationType==="page");
  assert.ok(firstSource);
  const page=await api("evidence/"+firstSource.evidenceId+"/original-page");
  assert.equal(page.pageNo,Number(firstSource.location));
  assert.ok(page.png.length>100);

  // Independently compute equity from the original terms. The fund cheque
  // is part of the round, never added to the post-money a second time.
  const pre=14+index, round=4+index%4, cheque=1+index%3;
  const currency=uk?"GBP":"USD", symbol=uk?"£":"$", unit=variant%2?" MM":"M";
  const name="Merchant Lane "+(index+1);
  const venture=await project(name,cheque*1e6);
  const arr=1240000+index*100000;
  const line="November 2026 ARR "+currency+" "+money(arr)+".";
  const terms="We are raising "+symbol+round+unit+" at "+symbol+pre+unit+" pre-money.";
  const deck=[name,terms,line,(80+index)+" paying customers.","Top customers account for 58% of revenue."].join("\n\n");
  await venture.upload("Deck.md",deck);
  await venture.call("claims/analyze",{actor});
  const val=await venture.call("valuation"), prev=await venture.call("waterfall");
  assert.equal(val.input.currency,currency);
  assert.equal(val.input.askingPreMoney,pre); assert.equal(val.input.investmentAmount,cheque);
  assert.equal(val.output.askingPostMoney,pre+round);
  assert.equal(val.output.reverseAsk.ownershipAtAskPct,round2(100*cheque/(pre+round)));
  const claims=(await venture.call("claim-intelligence")).claims;
  assert.deepEqual(claims.filter(c=>c.metricKey==="customer_count").map(c=>c.normalizedValueNumeric),[80+index]);
  const dilution=[0,.15,.38,.5][variant];
  const latest=await venture.call("valuation",{...val.input,vcm:{...val.input.vcm,expectedFutureDilution:dilution},
    expectedVersion:val.version},"PUT");
  const exit=round2(100*cheque/(pre+round)*(1-dilution));
  assert.equal(latest.output.reverseAsk.dilutedOwnershipAtExitPct,exit);
  const wf=await venture.call("waterfall");
  assert.equal(wf.scenario.baselineExitOwnershipPct,exit);
  assert.equal(wf.output.newInvestorFinalExitPct,exit);
  await venture.call("waterfall",{...prev.input,holdingYears:8,expectedVersion:prev.version},"PUT",409);
  await venture.call("valuation",{...val.input,askingPreMoney:60,expectedVersion:val.version},"PUT",409);
  await venture.call("follow-up",{draft:"Question "+index,expectedDraft:null},"PUT");
  await venture.call("follow-up",{draft:"Outdated",expectedDraft:null},"PUT",409);

  // Alternate between a matching statement and a real difference, and
  // between text and spreadsheet evidence. Check duplicate imports and runs.
  const discrepancy=(index+variant)%3!==0;
  const secondValue=discrepancy?arr-300000:arr;
  const finance=line.replace(money(arr),money(secondValue));
  const sheet=Boolean((variant+issuer)%2);
  const filename=sheet?"Finance.xlsx":"Finance.md";
  const content=sheet?await asSheet(finance):finance;
  const original=await venture.upload(filename,content);
  await venture.call("claims/analyze",{actor});
  assert.equal((await venture.upload("Second copy "+filename,content)).duplicate,true);
  const sync=async()=>{
    await venture.call("dd-requests/sync",{});
    await venture.call("dd-risks/import",{});
    assert.equal((await venture.call("dd-requests/sync",{})).added,0);
  };
  await sync();
  for(let run=0;run<2;run++){
    const job=await venture.call("screening-runs",{actor});
    let result;
    for(let retries=0;retries<100;retries++){
      await new Promise(done=>setTimeout(done,5));
      result=await api("screening-runs/"+job.id);
      if(result.status==="completed"||result.status==="failed")break;
    }
    assert.equal(result.status,"completed");
    assert.equal(result.usage?.modelCalls??0,0);
  }
  const before=await venture.call("memo-snapshot");
  assert.equal(before.followup,"Question "+index);
  assert.equal(before.valuation.output.askingPostMoney,pre+round);
  assert.deepEqual(before.workspace.conflicts.map(c=>c.metricKey),discrepancy?["arr"]:[]);
  assert.equal(before.workflow.requests.filter(r=>r.source==="conflict").length,Number(discrepancy));
  assert.equal(before.workflow.riskGate.gate,discrepancy?"blocked":"clear");
  for(const lang of ["zh","en"]){
    const text=memo(before,lang);
    assert.ok(text.includes(name));
    assert.doesNotMatch(text,/\[object Object\]|\bundefined\b|\bNaN\b/);
    const exportText=(await venture.call("dd-workflow/founder-request?locale="+lang)).text;
    assert.doesNotMatch(exportText,/risk gate|IC readiness|Outdated/i);
  }
  const current=before.workspace.evidence.find(e=>e.materialId===original.id && !e.disabledAt);
  assert.ok(current);
  const action=["replace","withdraw","disableAI","restrictStorage"][variant];
  if(variant===0){
    const nextLine=line.replace(money(arr),money(arr-150000));
    await venture.upload(filename,sheet?await asSheet(nextLine):nextLine,original.id);
    await venture.call("claims/analyze",{actor});
  }else if(variant===1){
    await api("evidence/"+current.id+"/disable",{actor,reason:"Withdrawn by finance"});
  }else{
    await api("materials/"+original.id+"/rights",{actor,reason:"Access update",rightsClass:"user_provided",
      aiProcessingAllowed:variant!==2,storageAllowed:variant!==3},"PATCH");
  }
  await sync();
  const after=await venture.call("memo-snapshot");
  assert.notEqual(after.valuation.version,before.valuation.version);
  assert.equal(after.followup,before.followup);
  if (variant===0){
    const amounts=after.workspace.conflicts.find(c=>c.metricKey==="arr").members.map(m=>m.normalizedValueNumeric);
    assert.deepEqual(amounts.sort((a,b)=>a-b),[arr-150000,arr]);
  }
  for(const lang of ["zh","en"]){
    const founder=(await venture.call("dd-workflow/founder-request?locale="+lang)).text;
    if(discrepancy){
      const old=[money(secondValue),String(secondValue),(secondValue/1000)+"K",(secondValue/1e6)+"M",(secondValue/1e4)+"万"];
      for(const token of old) for(const text of [memo(after,lang),founder])
        assert.doesNotMatch(text,new RegExp("(?<![\\d.])"+token.replace(".","\\.")+"(?!\\d)","i"),
          "Retired amount "+token+" in "+lang+" export");
    }
  }
  assert.equal((await listed.call("memo-snapshot")).followup,"");
  assert.equal((await api("dashboard")).items.length,2);
  return {company:prefix,files:files.length,mode,locale,page:page.pageNo,requests,pre,round,cheque,dilution,exit,sheet,discrepancy,action};
}

for (let index=0;index<20;index++) {
  const dir=await mkdtemp(join(tmpdir(),"pd9-round-"));
  let app;
  try {
    app=await buildServer(dir,index%2===1);
    const result=await runRound(index,app);
    assert.equal(version().id,build,"Source changed mid-run. Restart the sequence.");
    console.log(JSON.stringify({build,roundNumber:index+1,ok:true,...result}));
  } catch(error) {
    console.error(JSON.stringify({build,roundNumber:index+1,ok:false}));
    throw error;
  } finally {
    await app?.close();
    await rm(dir,{recursive:true,force:true,maxRetries:3});
  }
}
