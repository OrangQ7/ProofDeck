import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { reviewProject } from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";

const fixtures={
  independent:"3d625c5a40ad6b2ba6a10ef4902feed5f92a0b6b43d767e93ab9fbc123e5e93f",
  transfer:"8d2124e35c9b664904accc604ee27b3fb33440449ad6c1735f7d879c441ba9cb"
};
for(const [file,hash] of Object.entries(fixtures)){
 const raw=readFileSync(new URL("./fixtures/phase4-"+file+".json",import.meta.url),"utf8").replace(/\r\n/g,"\n");
 assert.equal(createHash("sha256").update(raw).digest("hex"),hash);
 for(const row of JSON.parse(raw)){
  test("Depth controls / "+file+" / "+row.name,async()=>{
    const pool=passages(row.texts.map((quotedText,i)=>({id:"e"+i,materialId:"d"+i,materialTitle:"Report"+i+".txt",
      sourceVersionId:"v"+i,aiProcessingAllowed:true,locationType:"paragraph",locationValue:"1",
      quotedText,evidenceType:"founder_claim"})));
    const findings=row.findings.map(({kind,analysis,verify,cited})=>({kind,analysis,verify,
      sources:cited.map(i=>({ref:pool[i].ref,whole:true}))}));
    let calls=0;
    const r=await reviewProject(pool,[],{mode:row.mode,locale:/[\u3400-\u9fff]/.test(findings[0].analysis)?"zh":"en"},
      {provider:"openai",apiKey:"fixture",independentReview:true},async(_,input)=>{
        const request=JSON.parse(input);
        ++calls;
        if(request.findings)return JSON.stringify({complete:true,checks:request.findings.map(({index})=>({index,verdict:"supported"}))});
        const replace=request.retry?.accepted?.length ? request.retry.replace.map(x=>x.kind):null;
        const proposed=replace?findings.filter(f=>replace.includes(f.kind)):findings;
        // When a section is absent, even repeating the original submission
        // must not turn that partial response into a complete decision.
        return JSON.stringify({findings:proposed.length?proposed:findings});
      });
    assert.ok(calls<=3 && !r.receipts.length);
    assert.equal(r.findings.length,row.expected==="allow"?findings.length:0,JSON.stringify({reason:r.reason,issues:r.issues,expected:row.expected}));
    if(row.expected==="allow")assert.ok(!r.partial&&r.reviewedBy);
    else assert.ok(r.issues.length && r.issues.every(i=>i.code.startsWith("depth_")||i.code==="missing_section"),
      JSON.stringify(r.issues));
  });
 }
}
