import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { reviewProject } from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import { passages } from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";

const data=readFileSync(new URL("./fixtures/phase3-independent.json",import.meta.url),"utf8").replace(/\r\n/g,"\n");
assert.equal(createHash("sha256").update(data).digest("hex"),"8bd8e0fe9afad547fc643bda4dc70d5ecb5aebf0dc947c37eb92224a8de86770");
for (const c of JSON.parse(data)) test("Independent evidence control: "+c.name,async()=>{
  const pool=passages(c.texts.map((text,index)=>({
    id:"e"+index,materialTitle:"File "+index,materialId:"f"+index,sourceVersionId:"v"+index,
    locationType:"page",locationValue:"1",aiProcessingAllowed:true,quotedText:text,evidenceType:"founder_claim",
  })));
  const sources=c.cited.map((i,j)=>({ref:pool[i].ref,...(c.quotes?.[j]?{quote:c.quotes[j]}:{whole:true})}));
  const finding={kind:"answer",analysis:c.analysis,verify:c.verify,sources};
  const out=await reviewProject(pool,[],{mode:"ask",question:"What does the company disclose?"},
    {provider:"openai",apiKey:"offline",independentReview:true},async(_,raw)=>{
      const request=JSON.parse(raw);
      return JSON.stringify(request.findings?{checks:[{index:0,verdict:"supported"}],complete:true}:{findings:[finding]});
    });
  assert.equal(out.receipts.length,0);
  assert.equal(out.findings.length,c.expected==="allow"?1:0,JSON.stringify(out.issues));
  if(c.expected==="hold") assert.ok(out.issues.length && out.issues.every(i=>!i.code.includes("error")));
  else assert.ok(out.reviewedBy&&!out.partial);
});
