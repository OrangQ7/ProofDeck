import {test} from "node:test";
import assert from "node:assert/strict";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {AnalystResponse} from "../apps/vc-web/src/components/AnalystResponse.tsx";
import {reviewProject} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {noncashQuestion} from "../apps/gateway/src/modules/vc-screening/analyst-noncash.ts";

// A synthetic allocation with different totals and pages from the public case.
function evidence(){
  return [
    "Year ended March 31, 2024",
    "Cash flows from operating activities",
    "Non-cash investing and financing activities:",
    "Common stock issued in exchange for intellectual property $ 62,500",
    "Shareholder loans forgiven to paid-in capital $900",
    "Shareholder loans settled in common shares $7,500",
    "During the year ended March 31,",
    "2024, the Company issued 471,200 shares to its CEO in exchange for intellectual property contributed to the",
    "Company and reimbursements to the CEO. The total value attributed to these transactions was $70,000, including",
    "$62,325 of intellectual property and $7,675 of reimbursements due to the CEO.",
    "No revenue has been earned to date."
  ].map((quotedText,i)=>({
    id:"e"+i,quotedText,contentHash:"hash"+i,materialId:"m",materialTitle:"Test.pdf",sourceVersionId:"v1",
    blockIndex:i,locationType:"page",locationValue:i<6?"3":"8",evidenceType:"founder_claim",
    aiProcessingAllowed:true,storageAllowed:true,parsedContentHash:"original",
  }));
}

test("An equal-total noncash split generates one sourced question, never a finding or a cash receipt",async t=>{
  const old=globalThis.React;
  globalThis.React=React;
  t.after(()=>{if(old)globalThis.React=old;else delete globalThis.React;});
  for(const zh of [true,false])for(const mode of ["thesis","challenge"]){
    const docs=evidence(), pool=passages(docs);
    const result=await reviewProject(pool,[],{mode,locale:zh?"zh":"en"},{provider:"local"});
    assert.equal(result.reason,"offline");
    assert.deepEqual(result.findings,[]);
    assert.deepEqual(result.receipts,[]);
    const questions=result.diligence;
    assert.equal(questions.length,new Set(questions.map(q=>q.topic)).size);
    assert.ok(questions.length<=4);
    const {question,sources}=questions.find(q=>q.topic==="cash");
    for(const value of ["$70,000","$62,500","$62,325","$175"])assert.ok(question.includes(value));
    assert.match(question,zh?/是否对应同一笔交易？/:/same transaction\?/);
    assert.doesNotMatch(question,/\$900|fraud|违规/);
    assert.deepEqual(new Set(sources.map(s=>s.location)),new Set(["3","8"]));
    for(const s of sources){
      const p=pool.find(p=>p.ref===s.ref);
      assert.equal(s.evidenceId,p.item.id);
      assert.equal(s.sourceVersionId,p.item.sourceVersionId);
      assert.equal(s.quote,p.item.quotedText);
    }
    const render=()=>renderToStaticMarkup(React.createElement(AnalystResponse,{result,zh,evidence:docs,
      eligible:new Set(docs.map(e=>e.id)),onEvidence(){}}));
    const html=render();
    assert.match(html,/\$175/);
    assert.match(html,zh?/第 3 页/:/p. 3/);
    assert.match(html,zh?/第 8 页/:/p. 8/);
    docs[9].storageAllowed=false;
    assert.match(render(),zh?/引用材料已更改/:/Sources changed/);
    assert.doesNotMatch(render(),/\$175/);
  }
});

test("Withhold the split on revoked, detached, ambiguous, restated or mismatched disclosures",()=>{
  for(const change of [
    d=>d[7].sourceVersionId="different", d=>d[9].materialId="another", d=>d[5].parsedContentHash="other",
    d=>d[8].locationValue="9",d=>d[3].storageAllowed=false,d=>d[4].disabledAt="2024-12-01",
    d=>d[9].aiProcessingAllowed=false,d=>d[5].supersedesId="base",d=>d[8].publicLead=true,
    d=>d[3].locatorMetadata={page:1}, d=>d[5].blockIndex+=1,d=>d.splice(4,1),
    d=>d[1].quotedText="Cash flows in thousands",d=>d[1].quotedText="Restated",
    d=>d[0].quotedText="Year ended March 31, 2023", d=>d[6].quotedText="Not during the year ended March 31,",
    d=>d[9].quotedText=d[9].quotedText.replace("7,675","7,670"),d=>d[3].quotedText=d[3].quotedText.replace("$","CA$"),
    d=>d[5].quotedText=d[5].quotedText.replace("7,500","7,600"),
    d=>d[9].quotedText=d[9].quotedText.replace("62,325","62,500").replace("7,675","7,500"),
    d=>d.push(...d.slice(6,10).map(e=>({...e,id:e.id+"other",locationValue:"10"}))),
  ]){
    const docs=evidence();change(docs);
    assert.equal(noncashQuestion(passages(docs),true,false),undefined,String(change));
  }
});
