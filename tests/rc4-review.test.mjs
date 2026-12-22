import assert from "node:assert/strict";
import {test} from "node:test";
import {reviewProject} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";
import {passages} from "../apps/gateway/src/modules/vc-screening/analyst-tools.ts";
import {validateRows} from "../apps/gateway/src/modules/vc-screening/analyst-validation.ts";
import {coveragePlan} from "../apps/gateway/src/modules/vc-screening/analyst-coverage.ts";
import {analystFormat,wireInput} from "../apps/gateway/src/modules/vc-screening/analyst-format.ts";
import {attachFragments} from "../apps/gateway/src/modules/vc-screening/analyst-fragments.ts";
import {closedSchedule} from "../apps/gateway/eval/remaining-run.ts";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {AnalystResponse} from "../apps/vc-web/src/components/AnalystResponse.tsx";

const pool=(...texts)=>passages(texts.map((quotedText,i)=>({id:"r"+i,materialId:"doc",sourceVersionId:"v",
  locationType:"page",locationValue:"2",materialTitle:"Report.pdf",quotedText,aiProcessingAllowed:true,blockIndex:i,evidenceType:"founder_claim"})));
const config={provider:"openai",apiKey:"fixture-only",independentReview:true};
const article=pool("Revenue was $27 million.","Net income was $3 million.");
const answer={kind:"answer",analysis:"Revenue was $27 million.",verify:"Reconcile the revenue ledger.",sources:[{ref:"E1",whole:true}]};
const fixed={...answer,analysis:"Revenue was $27 million. Net income was $3 million.",sources:[...answer.sources,{ref:"E2",whole:true}]};
const ask={mode:"ask",locale:"en",question:"What were revenue and net income?"};
async function replay(responses){
  const inputs=[];
  const result=await reviewProject(article,[],ask,config,async(s,body)=>{
    inputs.push(JSON.parse(body));return JSON.stringify(responses[inputs.length-1]);
  });
  assert(inputs.length<=3);
  return {inputs,result};
}
const accept={checks:[{index:0,verdict:"supported"}],complete:true};
const edit={checks:[{index:0,verdict:"missing_context",replacement:fixed}],complete:false};

test("RC4 sole accepted clause cannot silently cover a missing question or use numbers from verify",async t=>{
  const {inputs,result:r}=await replay([{findings:[{...answer,verify:"Check net income."}]},accept]);
  assert.deepEqual(inputs[1].omitted,["net income or loss"]);
  assert.equal(inputs[1].allowCorrection,true);
  assert.equal(r.partial,true);assert.deepEqual(r.missingFields,inputs[1].omitted);
  assert.equal(r.findings.length,1);assert.equal(r.issues.at(-1).code,"incomplete_coverage");
  const old=globalThis.React;globalThis.React=React;t.after(()=>{if(old)globalThis.React=old;else delete globalThis.React});
  const html=renderToStaticMarkup(React.createElement(AnalystResponse,{result:r,zh:false,onEvidence(){},eligible:new Set(["r0","r1"])}));
  assert.match(html,/net income or loss/);
});

test("RC4 a correction needs local checks and final independent approval",async()=>{
  const {inputs,result:r}=await replay([{findings:[answer]},edit,accept]);
  assert.deepEqual(r.traces.map(t=>t.phase),["initial","review","review"]);
  assert.equal(inputs[2].allowCorrection,false);assert.deepEqual(inputs[2].omitted,[]);
  assert.equal(r.partial,false);assert.equal(r.findings[0].analysis,fixed.analysis);
  for(const verdict of ["unsupported","contradiction","missing_context"]){
    const {result}=await replay([{findings:[answer]},edit,{complete:false,checks:[{index:0,verdict,replacement:fixed}]}]);
    assert.equal(result.findings.length,0);
  }
  const bad=structuredClone(edit);bad.checks[0].replacement.analysis="Revenue was $195 million.";
  const out=await replay([{findings:[answer]},bad,accept]);
  assert.equal(out.inputs.length,2);assert.equal(out.result.findings.length,0);
});

test("RC4 type failures cannot skip review or silently turn into a valid kind",async()=>{
  const {inputs,result}=await replay([{findings:[{...answer,kind:"risk"}]},{findings:[fixed]},accept]);
  assert.deepEqual(result.traces.map(x=>x.phase),["initial","repair","review"]);
  assert.match(inputs[1].retry.replace[0].hint,/answer or gap/);assert.equal(inputs[2].allowCorrection,false);
  assert.equal(result.findings[0].kind,"answer");
  const malformed={findings:[{...answer,kind:"risk"}]};
  const failure=await replay([malformed,malformed,accept]);
  assert.equal(failure.result.findings.length,0);
});

test("RC4 mode schemas limit sections, repairs, verdicts and citation types",()=>{
  for(const [mode,allowed] of Object.entries({ask:["answer","gap"],thesis:["thesis","condition","falsifier"],
    challenge:["objection","rebuttal"],crosscheck:["tension","consistent"]})){
    const format=analystFormat(mode,"initial",{});
    const f=format.json_schema.schema.properties.findings;
    assert.deepEqual(f.items.properties.kind.enum,allowed);
    assert.equal(f.items.properties.sources.minItems,mode==="crosscheck"?2:1);
    if(["challenge","thesis"].includes(mode))assert.equal(f.maxItems,f.minItems);
    const v=analystFormat(mode,"review",{findings:[{},{}],allowCorrection:false}).json_schema.schema.properties.checks;
    assert.equal(v.minItems,2);assert.equal(v.maxItems,2);assert(!v.items.properties.replacement);
    assert.deepEqual(v.items.properties.index.enum,[0,1]);
  }
  const fix=analystFormat("challenge","repair",{retry:{accepted:[{}],replace:[{kind:"rebuttal"}]}});
  assert.deepEqual(fix.json_schema.schema.properties.findings.items.properties.kind.enum,["rebuttal"]);
});

test("RC4 genuine split references must be present on one page and in adjacent blocks",()=>{
  const source=pool("Ending ARR was $8 billion, of which $75 million","was net new ARR added this quarter.");
  const draft={...answer,analysis:"Net new ARR was $75 million.",sources:fixed.sources};
  for(const patch of [{},{locationValue:"3"},{blockIndex:4},{sourceVersionId:"v2"},{materialId:"other"}]){
    const p=structuredClone(source);Object.assign(p[1].item,patch);
    const sent=new Map([[p[0].ref,p[0]]]);
    const linked=attachFragments(p,sent);
    const valid=Object.keys(patch).length===0;
    assert.equal(!!linked,valid);
    sent.set("E2",p[1]);
    const check=row=>validateRows([row],{pool:p,sent,mode:"ask"})[0];
    assert.equal(!!check(draft).finding,valid);
    assert.equal(!!check({...draft,sources:answer.sources}).finding,false);
    assert.equal(!!check({...draft,analysis:"Ending ARR was $75 million."}).finding,false);
  }
});

test("RC4 field checks require actual figures, explicitly bounded gaps or both comparison periods",()=>{
  const miss=(q,...texts)=>coveragePlan("ask",q,[],new Map()).missing(texts.map(analysis=>({analysis})),true);
  assert.deepEqual(miss("收入和净利润分别是多少？","收入为 100 万元，净利润尚未披露。"),[]);
  assert.deepEqual(miss("收入和净利润分别是多少？","收入为 100 万元，净利润待核验。"),["净利润或净亏损"]);
  assert.deepEqual(miss("比较两季收入和经营利润率。","本季度收入 100 万元。经营利润率为 12%。"),["收入","经营利润率"]);
  assert.deepEqual(miss("区分净新增 ARR、期末 ARR 的金额和同比增长。","净新增 ARR 为 $20 million。","期末 ARR 为 $50 million，同比增长 6%。"),["同比增速"]);
  assert.deepEqual(miss("比较两季经营利润率和收入。","第二财季经营利润率为 (20)%，第三财季为 (14)%。","第二财季收入为 $15 million，第三财季为 $17 million。"),[]);
  assert.deepEqual(miss("出货量与员工总数各多少？","出货量为 214 台。无法确定员工总数，需员工名册。"),[]);
});

test("RC4 repeated names do not conflate reports or leak internal IDs into compact requests",()=>{
  const excerpts=Array.from({length:12},(_,i)=>({ref:"E"+i,file:"Long document title.pdf",location:"1",text:"row "+i,type:"report"}));
  const payload=wireInput({excerpts},ref=>Number(ref.slice(1))<6?"version-a":"version-b");
  assert.equal(Object.keys(payload.documents).length,2);
  assert.notEqual(payload.excerpts[0].file,payload.excerpts[6].file);
  assert(!JSON.stringify(payload).includes("version-"));
  assert.deepEqual(payload.excerpts.map(x=>x.text),excerpts.map(x=>x.text));
});

test("RC4 continuation refuses missing history",t=>{
  const root=mkdtempSync(join(tmpdir(),"rc4-no-history-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  assert.throws(()=>closedSchedule(root,{}));
});
