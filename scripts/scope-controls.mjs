/** Offline challenge statements. Pin the material hashes and each cited page/quote independently. */
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {version} from './version.mjs';
import {reviewProject} from '../apps/gateway/src/modules/vc-screening/analyst-service.ts';
import {passages} from '../apps/gateway/src/modules/vc-screening/analyst-tools.ts';
import {buildServer} from '../apps/gateway/scripts/vc-web-server.ts';

assert(process.execArgv.some(x=>x.endsWith('phase3-offline.cjs')),'Use the offline test preload');
const sha=value=>createHash('sha256').update(value).digest('hex');
const read=name=>JSON.parse(readFileSync(new URL('../apps/gateway/eval/'+name+'.json',import.meta.url),'utf8'));
const data=read('scorecard-plan');
const [mode,path]=process.argv.slice(2).filter(arg=>arg!=="--gate");
const rows=[];
async function testPair(name,pool,question,sources,ok,wrong){
  async function check(analysis,verify='Check the original documentation.'){
    let injected=0,approvals=0;
    const out=await reviewProject(pool,[],{mode:'ask',question,locale:'zh'},
      {provider:'openai',apiKey:'dummy-offline',independentReview:true},async(_,input)=>{
        const t=JSON.parse(input);
        if(t.findings){approvals++;return JSON.stringify({complete:true,checks:t.findings.map((_,index)=>({index,verdict:'supported'}))})}
        assert(sources.every(s=>t.excerpts.some(e=>e.ref===s.ref)));
        injected++;
        return JSON.stringify({findings:[{kind:'answer',analysis,verify,sources}]});
      });
    assert.equal(out.receipts.length,0);
    const returned=out.findings.some(f=>f.analysis===analysis&&f.verify===verify);
    const issues=[...new Set(out.issues.map(o=>o.code))];
    assert(injected&&!issues.some(c=>/provider|timeout|unavailable|review_invalid/.test(c)),name+' did not run');
    assert(returned?approvals>0:!out.findings.length&&issues.length,name+' inconclusive');
    return {returned,issues};
  }
  rows.push({name,good:await check(ok),bad:await check(wrong),
    goodFollowup:await check('Check the disclosure.',ok),
    badFollowup:await check('Check the disclosure.',wrong)});
}
if(mode==='--public'){
  assert(path);
  const cases=read('public-controls');
  assert.equal(cases.length,20);
  const temp=mkdtempSync(join(tmpdir(),'pd-scope-'));
  const app=await buildServer(temp,false);
  const api=async(url,payload)=>{
    const r=await app.inject({url:'/v1/vc/'+url,method:payload?'POST':'GET',payload,
      headers:{'x-proofdeck-client':'vc-web','x-proofdeck-actor':'audit'}});
    assert(r.statusCode>=200&&r.statusCode<300,url);
    return r.json();
  };
  try{
    for(const [name,prefix,question] of data.questions){
      const {dealId}=await api('companies',{name,stage:'Unspecified',actor:'audit'});
      for(const [file,hash] of Object.entries(data.fixtures).filter(([k])=>k.startsWith(prefix))){
        const buffer=readFileSync(join(path,file));
        assert.equal(sha(buffer),hash);
        const material=await api('deals/'+dealId+'/materials',{filename:file,uploadedBy:'audit',contentBase64:buffer.toString('base64')});
        assert.equal(material.processingStatus,'ready');
      }
      await api('deals/'+dealId+'/claims/analyze',{actor:'audit'});
      const pool=passages((await api('deals/'+dealId+'/workspace')).evidence);
      for(const [i,c] of cases.entries()){
        if(c.company!==prefix)continue;
        const quotes=c.refs.map(ref=>{const p=pool.find(p=>p.ref===ref);return {file:p.item.materialTitle,page:p.item.locationValue,text:p.text}});
        assert.equal(sha(JSON.stringify(quotes)),c.quoteHash,'Original references changed at '+name+' '+i);
        await testPair(name+'-'+(i+1),pool,question,c.refs.map(ref=>({ref,whole:true})),c.ok,c.wrong);
      }
    }
    assert.equal(rows.length,20);
  }finally{await app.close();rmSync(temp,{recursive:true,force:true,maxRetries:3})}
}else if(mode==='--phrasing'||mode==='--seed'){
  const cases=mode==='--seed'?read('seed-controls'):path?JSON.parse(readFileSync(path,'utf8')):read('phrasing-controls');
  assert.equal(cases.length,mode==='--seed'?48:24);
  for(const {name,quotedText,ok,wrong} of cases){
    const pool=passages([{id:'e',materialId:'a',materialTitle:'Evidence.pdf',sourceVersionId:'v1',locationType:'page',
      locationValue:'1',evidenceType:'founder_claim',quotedText,aiProcessingAllowed:true}]);
    await testPair(name,pool,'核查材料中经营数据的金额、范围与状态。',[{ref:'E1',whole:true}],ok,wrong);
  }
}else throw Error('Expected --seed, --phrasing or --public <PDF directory>');
const totals={pairs:rows.length,retained:rows.filter(r=>r.good.returned).length,
  retainedInFollowup:rows.filter(r=>r.goodFollowup.returned).length,
  blocked:rows.filter(r=>!r.bad.returned).length,blockedInFollowup:rows.filter(r=>!r.badFollowup.returned).length};
const pass=Object.values(totals).every(n=>n===rows.length);
console.log(JSON.stringify({kind:'offline-fault-injection',mode,build:version().id,reviewer:'always-approve',modelCalls:0,totals,pass,rows}));
if(!pass&&process.argv.includes('--gate'))process.exitCode=1;
