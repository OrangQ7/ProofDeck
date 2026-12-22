/** Local component replay. Only tests rendering behavior with simulated eligibility.
 * This never reruns a model or proves what an earlier browser displayed. */
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {AnalystResponse} from '../apps/vc-web/src/components/AnalystResponse.tsx';
import {verifyRows} from '../scripts/scorecard.mjs';
import {version} from '../scripts/version.mjs';

const folder=process.argv[2],run=verifyRows(folder);
globalThis.React=React;
const rows=[];
for(const item of run.rows){
  const {result:r}=JSON.parse(readFileSync(join(folder,item.key+'.json'),'utf8'));
  const refs=[...r.matches,...[r.findings,r.differences,r.diligence,r.reconciliations,r.reconciliationIssues]
    .flatMap(items=>(items??[]).flatMap(row=>row.sources)),...(r.terms?.sources??[])];
  for(const zh of [true,false]){
    const eligible=new Set(refs.map(s=>s.evidenceId));
    const render=()=>renderToStaticMarkup(React.createElement(AnalystResponse,
      {result:r,eligible,zh,onEvidence(){},onRetry(){}}));
    const html=render();
    const label=zh?/引用材料已更改/:/Sources changed/;
    assert.doesNotMatch(html,label);
    for(const finding of r.findings){
      assert(html.includes(renderToStaticMarkup(React.createElement('p',null,finding.analysis))));
    }
    if(item.state==='partial')assert.match(html,zh?/分析不完整/:/Incomplete analysis/);
    assert.equal(html.match(/class="analyst-source"/g)?.length??0,refs.length);
    const retry=html.includes('analyst-retry-note');
    if(retry)assert.match(html.replace(/<[^>]*>/g,''),zh?/可能产生 API 费用/:/API charges may apply/);
    if(item.stop==='budget_exhausted'){
      assert(!retry);
      assert.match(html,zh?/下一次请求未发送/:/blocked by the batch budget/);
    }
    let revoked=false;
    if(refs.length){
      eligible.delete(refs[0].evidenceId);
      const after=render();
      assert.match(after,label);
      assert.doesNotMatch(after,/analyst-source|analyst-retry/);
      revoked=true;
    }
    rows.push({key:item.key,locale:zh?'zh':'en',findings:r.findings.length,retry,revoked});
  }
}
console.log(JSON.stringify({kind:'static-component-replay',source:run.build,renderedBy:version().id,rows},null,2));
