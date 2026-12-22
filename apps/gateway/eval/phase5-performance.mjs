// Offline only. Run from repo root with node --import tsx --require ./scripts/offline-only.cjs apps/gateway/eval/phase5-performance.mjs [public-pdf-dir]
import {strict as assert} from "node:assert";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {buildServer} from "../scripts/vc-web-server.ts";

const originals=[
  ["GitLab", "GitLab_Earnings_Release_2026-09-01.pdf","GitLab_Earnings_Release_2026-12-01.pdf"],
  ["Hesai", "Hesai_Group_Financial_Results_2026-11-10.pdf","Hesai_Group_Earnings_Release_2026-11-16.pdf"],
  ["Hugy","a-financialreports.pdf","a-offeringstatement.pdf"],
  ["Li Auto","Li_Auto_Financial_Results_2026-11-25.pdf"],
  ["CrowdStrike","CrowdStrike_Earnings_Release.pdf"],
];
const sha=data=>createHash("sha256").update(data).digest("hex");
const median=xs=>xs.slice().sort((a,b)=>a-b)[Math.floor(xs.length/2)];
const measure=async fn=>{
  const start=performance.now();
  const out=await fn();
  return {ms:+(performance.now()-start).toFixed(2),out};
};

// Synthetic 272-page text-layer PDF. Independent of the size and layout of any issuer filing.
function largeDocument() {
  const objects=["<< /Type /Catalog /Pages 2 0 R >>","","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids=[];
  for(let page=1;page<=272;page++){
    const id=objects.length+1;
    kids.push(id+" 0 R");
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents "+(id+1)+" 0 R >>");
    const lines=Array.from({length:12},(_,i)=>"Appendix "+page+" line "+(i+1)+" - Dispatch software installation notes for the field team.");
    if(page===1)lines[0]="Northline Systems - Seed";
    if(page===136)lines[4]="FY2025 revenue USD 2,400,000.";
    if(page===272)lines[11]="FY2025 gross margin was 31%.";
    const content="BT /F1 11 Tf 36 790 Td\n"+lines.map(s=>"("+s+") Tj 0 -28 Td").join("\n")+"\nET";
    objects.push("<< /Length "+content.length+" >>\nstream\n"+content+"\nendstream");
  }
  objects[1]="<< /Type /Pages /Kids ["+kids.join(" ")+"] /Count "+kids.length+" >>";
  let body="%PDF-1.4\n";
  const offsets=objects.map((obj,i)=>{const offset=body.length; body+=(i+1)+" 0 obj\n"+obj+"\nendobj\n";return String(offset).padStart(10,"0")+" 00000 n \n"});
  const xref=body.length;
  return Buffer.from(body+"xref\n0 "+(objects.length+1)+"\n0000000000 65535 f \n"+offsets.join("")+"trailer\n<< /Size "+(objects.length+1)+" /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n");
}
const actor="Offline check";
async function check(){
  const dir=await mkdtemp(join(tmpdir(),"pd-phase5-"));
  let app;
  try{
    app=await buildServer(dir);
    const request=async (suffix,payload)=>{
      const reply=await app.inject({url:"/v1/vc/"+suffix,method:payload?"POST":"GET",payload,headers:{"x-proofdeck-client":"vc-web"}});
      assert.ok(reply.statusCode>=200 && reply.statusCode<300,suffix+" "+reply.statusCode+" "+reply.body.slice(0,150));
      return reply.json();
    };
    assert.equal((await request("runtime-config")).provider,"local");
    const create=async(name,stage="Seed")=>"deals/"+(await request("companies",{name,stage,sector:"B2B software",actor})).dealId;
    async function ingest(name,files,stage){
      const root=await create(name,stage);
      const data=files.map(([filename,buf])=>({filename,contentBase64:buf.toString("base64")}));
      const preview=await measure(()=>request("imports/profile-preview",data[0]));
      const upload=await measure(async()=>{for(const item of data)assert.equal((await request(root+"/materials",{...item,uploadedBy:actor})).processingStatus,"ready")});
      const analyze=await measure(()=>request(root+"/claims/analyze",{actor}));
      const read=await measure(()=>request(root+"/workspace"));
      const {evidence,conflicts}=read.out;
      assert.equal(new Set(evidence.map(e=>e.materialId)).size,files.length);
      const pages=new Set(evidence.map(e=>e.materialTitle+"|"+e.locationValue)).size;
      const fingerprint=sha(JSON.stringify(evidence.map(e=>[e.materialTitle,e.locationValue,e.blockIndex,e.quotedText]).sort()));
      const duplicate=await measure(()=>request(root+"/materials",{...data[0],uploadedBy:actor}));
      assert.equal(duplicate.out.duplicate,true);
      const repeat=await measure(()=>request(root+"/claims/analyze",{actor}));
      assert.equal(repeat.out.created,0);
      const facts=(await request(root+"/claim-intelligence")).claims.filter(c=>c.normalizedValueNumeric!=null)
        .map(c=>[c.metricKey,c.normalizedValueNumeric,c.normalizedUnit,c.periodLabel]).sort();
      if(name==="Northline"){
        assert.equal(pages,272);
        assert.ok(evidence.some(e=>e.locationValue==="136" && e.quotedText.includes("2,400,000")));
        assert.ok(evidence.some(e=>e.locationValue==="272" && e.quotedText.includes("31%")));
        assert.ok(facts.some(([k,n])=>k==="revenue" && n===2400000));
        assert.ok(facts.some(([k,n])=>k==="gross_margin" && n===31));
      }
      let routing;
      if(name==="Northline"){
        const t=await measure(async()=>{
          const newRun=await request(root+"/screening-runs",{actor});
          const run=await request("screening-runs/"+newRun.id);
          assert.equal(run.status,"completed");
          const ids=new Set(run.modules.flatMap(m=>m.inputEvidenceIds));
          const routed=evidence.filter(e=>ids.has(e.id));
          return {middle:routed.some(e=>e.quotedText.includes("2,400,000")),end:routed.some(e=>e.quotedText.includes("31%")),items:ids.size};
        });
        routing={...t.out,ms:t.ms};
      }
      return {name,routing,files:files.length,pages,blocks:evidence.length,claims:analyze.out.claims,conflicts:conflicts.length,
        numeric:facts.length,factsHash:sha(JSON.stringify(facts)),fingerprint,
        preview:preview.ms,upload:upload.ms,claimsMs:analyze.ms,read:read.ms,duplicate:duplicate.ms,recheck:repeat.ms};
    }
    // Warm up the PDF reader once. A separate empty process is used for each sample.
    const big=largeDocument();
    await request("imports/profile-preview",{filename:"warmup.pdf",contentBase64:big.toString("base64")});
    const docs=[await ingest("Northline",[["stress.pdf",big]],"Seed")];
    if(process.argv[2])for(const [name,...names] of originals){
      const files=await Promise.all(names.map(async f=>[f,await readFile(join(process.argv[2],f))]));
      docs.push(await ingest(name,files,"Unspecified"));
    }
    const projects=[];
    for(let i=1;i<=60;i++){
      const root=await create("Synthetic "+String(i).padStart(2,"0"));
      projects.push(root);
      const note="A dispatch platform for service teams. "+i+" paying customers.\n\nFY2025 revenue USD 2,400,000.";
      await request(root+"/materials",{filename:"note.md",uploadedBy:actor,contentBase64:Buffer.from(note).toString("base64")});
      await request(root+"/claims/analyze",{actor});
    }
    const batch=await measure(async()=>{
      for(const root of projects.slice(0,10)){
        const run=await request(root+"/screening-runs",{actor});
        let state;
        do{
          await new Promise(r=>setImmediate(r));
          state=await request("screening-runs/"+run.id);
        }while(["queued","running"].includes(state.status));
        assert.equal(state.status,"completed");
        assert.equal(state.usage.modelCalls,0);
        assert.equal(state.modules.length,8);
        assert.ok(state.modules.every(m=>m.status==="completed"));
      }
    });
    const readings=[],dash=[];
    for(let i=0;i<11;i++){
      const single=await measure(()=>request(projects[0]+"/workspace"));
      const all=await measure(()=>request("dashboard"));
      assert.equal(all.out.items.length,60+docs.length);
      assert.deepEqual(single.out.deal,all.out.items.find(d=>d.id===single.out.deal.id));
      readings.push(single.ms);dash.push(all.ms);
    }
    console.log(JSON.stringify({docs,projects:60+docs.length,screen10:batch.ms,single:median(readings),dashboard:median(dash)}));
  }finally{await app?.close();await rm(dir,{recursive:true,force:true})}
}
await check();
