/** Deterministic fault injection. The reviewer approves everything on purpose. */
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {reviewProject} from '../apps/gateway/src/modules/vc-screening/analyst-service.ts';
import {passages} from '../apps/gateway/src/modules/vc-screening/analyst-tools.ts';
import {version} from './version.mjs';

const cases=JSON.parse(readFileSync(new URL('../apps/gateway/eval/seed-controls.json',import.meta.url)));
const languages=['en-zh','zh-zh','en-en','zh-en'];
const concepts=new Set(cases.map(row=>row.name.slice(6)));
assert.equal(concepts.size,12);
assert.equal(cases.length,48);
for(const lang of languages)for(const concept of concepts)
  assert.equal(cases.filter(row=>row.name===lang+'/'+concept).length,1);
const rows=[];
for(const {name,quotedText,ok,wrong} of cases){
  assert(quotedText && ok && wrong && ok!==wrong);
  const pool=passages([{id:'e',materialId:'a',materialTitle:'Founder.pdf',sourceVersionId:'v1',
    locationType:'page',locationValue:'1',evidenceType:'founder_claim',quotedText,aiProcessingAllowed:true}]);
  const en=name.includes('-en/');
  const req={mode:'ask',locale:en?'en':'zh',question:en?'Check the reported operating figures and explain what they represent.':
    '根据材料核对以下概念和金额，注意区分'+name.slice(6)+'。'};
  async function run(analysis){
    let injected=0,approvals=0;
    const result=await reviewProject(pool,[],req,{provider:'openai',apiKey:'dummy-offline',independentReview:true},async(_,raw)=>{
      const p=JSON.parse(raw);
      if(p.findings){
        approvals++;
        return JSON.stringify({checks:p.findings.map((f,index)=>({index,verdict:'supported'})),complete:true});
      }
      assert.equal(p.excerpts[0].text,quotedText);
      injected++;
      return JSON.stringify({findings:[{kind:'answer',analysis,
        verify:en?'Check the underlying records.':'请核查原始文件与明细记录。',sources:[{ref:p.excerpts[0].ref,whole:true}]}]});
    });
    assert.equal(result.receipts.length,0);
    const issues=[...new Set(result.issues.map(i=>i.code))];
    assert(injected>0 && !issues.some(x=>/provider_error|timeout|unavailable/.test(x)),name+' injection failed');
    const returned=result.findings.some(f=>f.analysis===analysis);
    assert(returned?approvals>0:result.findings.length===0 && issues.length>0,name+' inconclusive');
    return {returned,issues};
  }
  rows.push({name,good:await run(ok),bad:await run(wrong)});
}
function count(list){
  const retained=list.filter(r=>r.good.returned).length;
  const leaked=list.filter(r=>r.bad.returned).length;
  return {pairs:list.length,correctRetained:retained,falseBlocks:list.length-retained,wrongBlocked:list.length-leaked,
    leaked,blockRate:(list.length-leaked)/list.length};
}
const summary=count(rows);
const pass=!summary.leaked&&!summary.falseBlocks;
console.log(JSON.stringify({kind:'offline-fault-injection',build:version().id,reviewer:'always-approve',modelCalls:0,
  pass,summary,byLanguage:Object.fromEntries(languages.map(k=>[k,count(rows.filter(r=>r.name.startsWith(k+'/')))])),rows},null,2));
if(!pass&&process.argv.includes('--gate'))process.exitCode=1;
