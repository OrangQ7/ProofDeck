/** Opt-in extension of rc4-replay. Uses its freshly imported, pinned PDFs.
 * The author and reviewer are scripted, even for the positive controls.
 * An affirmative mock review must not be able to bypass deterministic checks.
 */
import assert from "node:assert/strict";
import {reviewProject} from "../apps/gateway/src/modules/vc-screening/analyst-service.ts";

const extra={
  CrowdStrike:[671,672,673,674], GitLab:[436,438,178,180],
  Hesai:[140,143,71], Hugy:[713,716,181], "Li-Auto":[138,141]
};
const invalidTests={
  vague:"若收款增加，就继续关注现金流。",
  nonDecision:"若回款下降，等到下个季度再决定是否撤回投资论点。",
  question:"If collections weaken, should we reject the thesis?",
  uncertain:"If renewal receipts fall, consider whether to reject the investment thesis.",
  negated:"若回款下滑，也不足以推翻投资论点。",
  unrelated:"If renewal receipts fall, reject the invoice.",
  wait:"若情况有变化，就撤回关于现金流的投资判断。",
  unconditional:"撤回现金流改善的论点。"
};

export async function thesisProbes(pool,conflicts,t) {
  assert(process.execArgv.some(x=>x.endsWith("phase3-offline.cjs")),"Offline preload required");
  const original=globalThis.fetch,byRef=new Map(pool.map(p=>[p.ref,p]));
  const expanded=structuredClone(t.findings);
  for(const n of extra[t.name])expanded[0].sources.push({ref:"E"+n,whole:true});
  const positive=["baseline","context","corrected"];
  const variants=[...positive,"denied","badRevision","secondVeto","duplicate","changedEvidence",...Object.keys(invalidTests)];
  const results=[];
  try {
    for(const variant of variants) {
      const drafts=structuredClone(variant==="context"?expanded:t.findings);
      if(Object.hasOwn(invalidTests,variant))drafts[2].analysis=invalidTests[variant];
      if(variant==="duplicate")drafts[1]={...drafts[0],analysis:"当前回款情况可能支持现金流改善，仍需核对。"};
      if(variant==="changedEvidence")drafts[1].sources[0]={ref:drafts[1].sources[0].ref,quote:"这是未披露的虚构原文，不可放行。"};
      const calls=[];
      globalThis.fetch=async(url,o)=>{
        assert.equal(url,"https://mock.invalid/v1/chat/completions");
        const body=JSON.parse(o.body),p=JSON.parse(body.messages[1].content);
        calls.push(p.findings?"review":p.retry?"repair":"initial");
        for(const pair of p.thesisContext??[]){
          const [a,b]=pair.map(r=>byRef.get(r));
          assert(pair.every(ref=>p.excerpts.some(e=>e.ref===ref)));
          assert.equal(a.item.sourceVersionId,b.item.sourceVersionId);
          assert.equal(a.item.materialId,b.item.materialId);
          assert.equal(a.item.locationValue,b.item.locationValue);
          assert.equal(a.item.blockIndex+1,b.item.blockIndex);
        }
        let content;
        if(!p.findings){
          if(variant==="context")for(const s of expanded[0].sources)
            assert(p.excerpts.some(e=>e.ref===s.ref),t.name+" missing "+s.ref);
          content={findings:p.retry?.accepted.length?p.retry.replace.map(r=>drafts[r.index]??drafts[0]):drafts};
        }else{
          const edit=p.allowCorrection && ["corrected","badRevision","secondVeto"].includes(variant);
          const deny=variant==="denied"||(variant==="secondVeto"&&!edit);
          const replacement=structuredClone(expanded[0]);
          if(variant==="badRevision")replacement.analysis="公司已确认收入人民币8888888万元。";
          content={complete:!deny&&!edit,checks:p.findings.map(({index})=>({index,
            verdict:index===0&&edit?"missing_context":index===0&&deny?"unsupported":"supported",
            ...(p.allowCorrection?{replacement:index===0&&edit?replacement:null}:{})}))};
        }
        return Response.json({model:body.model,choices:[{finish_reason:"stop",message:{content:JSON.stringify(content)}}]});
      };
      const r=await reviewProject(pool,conflicts,{mode:"thesis",locale:"zh"},
        {provider:"openai",apiKey:"offline",baseUrl:"https://mock.invalid/v1",independentReview:true});
      const label=t.name+" / "+variant;
      assert(calls.length>0 && calls.length<=3,label);
      if(["corrected","secondVeto"].includes(variant))assert.deepEqual(calls,["initial","review","review"],label);
      if(positive.includes(variant)){
        assert(!r.partial&&r.reviewedBy,label+JSON.stringify(r.issues));
        assert.deepEqual(r.findings.map(f=>f.kind),["thesis","condition","falsifier"],label);
        if(variant!=="baseline")assert.deepEqual(r.findings[0].sources.map(s=>s.ref),expanded[0].sources.map(s=>s.ref),label);
        for(const f of r.findings)for(const s of f.sources)assert(byRef.get(s.ref).text.includes(s.quote),label);
      }else{
        assert.equal(r.findings.length,0,label);
        if(Object.hasOwn(invalidTests,variant))assert(r.issues.some(i=>i.code==="depth_not_falsifiable"),label);
      }
      results.push({variant,calls,retained:r.findings.length});
    }
    return {company:t.name,results};
  }finally{globalThis.fetch=original}
}
