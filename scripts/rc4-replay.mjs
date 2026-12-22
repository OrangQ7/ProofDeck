/** Exercise the real request serializer and ingestion pipeline. Network is forbidden.
 * These are archived public-material editorial drafts, not previous Sol outputs.
 * No old verdict is reused. Synthetic approvals and rejections are kept separate.
 */
import {readFileSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {buildServer} from "../apps/gateway/scripts/vc-web-server.ts";
import {passages,conflictSources} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {reviewProject} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import {analyzeRetrieval} from "../apps/gateway/eval/analyst-retrieval.ts";
import {version} from "./version.mjs";

assert(process.execArgv.some(x=>x.endsWith("phase3-offline.cjs")),"Offline preload required");
const root=process.argv[2]; assert(root,"Supply the eight pinned public filings");
const hash=x=>createHash("sha256").update(x).digest("hex");
const read=name=>JSON.parse(readFileSync(new URL("../apps/gateway/eval/"+name+".json",import.meta.url),"utf8"));
const drafts=read("rc4-drafts"),plan=read("scorecard-plan");
const tmp=mkdtempSync(join(tmpdir(),"pd-rc4-")),app=await buildServer(tmp,false);
const detailed=process.argv.includes("--thesis"),thesisChecks=[];
const results=[],benchmark=[],original=globalThis.fetch;
async function api(url,payload){
  const r=await app.inject({url:"/v1/vc/"+url,method:payload?"POST":"GET",payload,
    headers:{"x-proofdeck-client":"vc-web","x-proofdeck-actor":"audit"}});
  assert.ok(r.statusCode<300);return r.json();
}
async function probe(pool,conflicts,t,question,denial){
  let found=0,author,review;
  const bytes=[];
  globalThis.fetch=async(url,options)=>{
    assert.equal(url,"https://mock.invalid/v1/chat/completions");
    const body=JSON.parse(options.body), input=JSON.parse(body.messages[1].content);
    const format=body.response_format;
    assert.equal(format.type,"json_schema");assert.equal(format.json_schema.strict,true);
    bytes.push(body.messages.reduce((n,m)=>n+Buffer.byteLength(m.content),0)+Buffer.byteLength(JSON.stringify(format)));
    let content;
    if(!input.findings){
      assert.equal(input.canRequest,false);
      author=input;
      for(const [ref,digest] of Object.entries(t.refs)){
        const e=input.excerpts.find(p=>p.ref===ref);assert(e,t.key+" missing "+ref);
        const title=input.documents?.[e.file]?.title??e.file;
        assert.equal(hash(JSON.stringify([title,e.location,e.text])),digest,t.key+" changed "+ref);
        found++;
      }
      content={findings:t.findings};
    }else{
      review=input;
      content={complete:!denial,checks:input.findings.map(({index})=>({index,
        verdict:denial?"unsupported":"supported",replacement:null}))};
    }
    // No usage or billable receipt is manufactured by this harness.
    return Response.json({model:body.model,choices:[{finish_reason:"stop",message:{content:JSON.stringify(content)}}]});
  };
  try{
    const r=await reviewProject(pool,conflicts,{mode:t.mode,locale:"zh",question:t.mode==="ask"?question:""},
      {provider:"openai",baseUrl:"https://mock.invalid/v1",apiKey:"offline",independentReview:true});
    assert.deepEqual(r.traces.map(x=>x.phase),["initial","review"],t.key+JSON.stringify(r.issues));
    assert.equal(review.allowCorrection,true);assert.equal(r.findings.length,denial?0:t.findings.length,t.key);
    if(denial){assert.equal(r.reviewedBy,undefined);return}
    assert(!r.partial&&!r.issues.length,t.key+JSON.stringify(r.issues));
    for(const f of r.findings)for(const q of f.sources){
      const row=pool.find(p=>p.ref===q.ref);
      assert(row&&row.item.materialTitle===q.title&&row.item.locationValue===q.location&&row.text.includes(q.quote));
    }
    results.push({key:t.key,retained:r.findings.length,found,goals:author.coverage?.length??0,
      fragments:author.fragments??[],bytes,phases:r.traces.map(x=>x.phase),citations:r.findings.reduce((n,f)=>n+f.sources.length,0)});
  }finally{globalThis.fetch=original}
}
try{
  for(const [name,prefix,question] of plan.questions){
    const {dealId}=await api("companies",{name,stage:"Unspecified",actor:"audit"}),base="deals/"+dealId;
    for(const [filename,digest] of Object.entries(plan.fixtures).filter(([f])=>f.startsWith(prefix))){
      const buffer=readFileSync(join(root,filename));assert.equal(hash(buffer),digest);
      const doc=await api(base+"/materials",{filename,uploadedBy:"audit",contentBase64:buffer.toString("base64")});
      assert.equal(doc.processingStatus,"ready");
    }
    await api(base+"/claims/analyze",{actor:"audit"});
    const ws=await api(base+"/workspace"),pool=passages(ws.evidence),conflicts=conflictSources(pool,ws.conflicts);
    const {reports,...counts}=analyzeRetrieval(name,pool);
    assert.equal(counts.targets,counts.context);assert.equal(counts.broadTargets,counts.broadContext);benchmark.push(counts);
    for(const t of drafts.filter(c=>c.name===name.replace(" ","-"))){
      await probe(pool,conflicts,t,question,false);
      await probe(pool,conflicts,t,question,true);
      if(detailed && t.mode==="thesis"){
        const {thesisProbes}=await import("./rc6-thesis.mjs");
        thesisChecks.push(await thesisProbes(pool,conflicts,t));
      }
    }
  }
  assert.equal(new Set(results.map(r=>r.key)).size,18);
  if(detailed)assert.equal(new Set(thesisChecks.map(t=>t.company)).size,5);
  console.log(JSON.stringify({build:version().id,kind:"simulated-transport",author:"archived-editorial",
    realRequests:0,rejectedAll:results.length,benchmark,results,...(detailed?{thesisChecks}:{})}));
}finally{globalThis.fetch=original;await app.close();rmSync(tmp,{recursive:true,force:true,maxRetries:3})}
