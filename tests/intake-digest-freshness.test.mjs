import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VcIntakeService } from '../apps/gateway/src/modules/vc-screening/intake-service.ts';

const make = (evidence, coverage=80) => {
  const ws = {
    deal: { id:'demo', companyName:'Fictional Cairn Signals', latestRunId:'run-1',
      evidenceCoverage:coverage, screeningScore:78, suggestedResult:'proceed',
      redFlags:['Old customer-loss warning'], spikes:[{label:'Legacy score insight'}] },
    runs: [{ id:'run-1', model:'test-model', status:'completed',
      criteria:[{rawScore:1,label:'Old cohort claim',rationale:'Outdated inputs',evidenceIds:['source-1']}] }],
    conflicts:[],
    evidence,
  };
  return new VcIntakeService('/tmp',null,null,null,{company:()=>ws},'http://127.0.0.1:5228').buildScreeningDigest(ws.deal.id);
};
test('the inbox digest does not send a stale investment verdict after its cited material changes',()=>{
  const fresh=make([{id:'source-1',disabledAt:null,aiProcessingAllowed:true,storageAllowed:true}]);
  assert.equal(fresh.score,78);
  assert.equal(fresh.verdict,'proceed');
  for (const evidence of [
    [],
    [{id:'source-1',disabledAt:'2026-12-16',aiProcessingAllowed:true,storageAllowed:true}],
    [{id:'source-1',disabledAt:null,aiProcessingAllowed:false,storageAllowed:true}]
  ]){
    const stale=make(evidence);
    assert.equal(stale.verdict,null);
    assert.equal(stale.score,null);
    assert.equal(stale.coverage,null);
    assert.doesNotMatch(stale.markdown,/评级|Old customer-loss warning|Old cohort claim/);
    assert.match(stale.verdictLabelEn,/refresh|stale|out of date/i);
  }
});
