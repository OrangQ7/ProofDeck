// Run from package root with node --import tsx --test tests/finance-audit.test.mjs
// Source links, interpretation and units are in FINANCE-AUDIT.md.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildDefaultValuationInput as valuation,evaluateValuationModel as price,validValuationAssumptions as valid} from '../apps/gateway/src/modules/vc-screening/valuation-engine.ts';
import {buildDefaultWaterfallInput as water,evaluateWaterfallModel as waterfall,baselineDilutionRounds as baseline} from '../apps/gateway/src/modules/vc-screening/waterfall-engine.ts';
import {buildDefaultForensicsInput as book,evaluateFinancialForensics as analyze,computeVcmTornado} from '../apps/gateway/src/modules/vc-screening/financial-forensics-engine.ts';
import {buildDefaultPortfolioSimulatorInput as fund,simulateVcPortfolio as simulate} from '../apps/gateway/src/modules/vc-screening/decision-portfolio-engine.ts';
import {extractQuotedTransaction as quotes,originalTransaction as disclosure} from '../apps/gateway/src/modules/vc-screening/transaction-terms.ts';
import {buildServer} from '../apps/gateway/scripts/vc-web-server.ts';
function near(value,reference,eps=1e-7,label=''){
  assert.ok(Number.isFinite(value) && Math.abs(value-reference)<=eps,label+' '+value+' expected '+reference+' ±'+eps)
}
const pct=(v,r)=>near(v,r,.00500001,'percentage points');
// Company, currency, pre (first three reported, rest computed), total, reported post; amounts in millions.
const cases=[
 ['Monzo A','GBP',24,5.987618,29.987618],['Monzo B','GBP',45.2,4.8,50],['Monzo C','GBP',65,22.25,87.25],
 ['OpenAI Oct 24','USD',150400,6600,157000],['OpenAI Mar 25','USD',260000,40000,300000],
 ['Anthropic E','USD',58000,3500,61500],['Anthropic F','USD',170000,13000,183000],
 ['Anthropic G','USD',350000,30000,380000],['Cursor D','USD',27000,2300,29300],['Waymo Feb 26','USD',110000,16000,126000]
];
const example=()=>({...valuation({stage:'Seed',currency:'GBP',requestedCheckSize:1000000,currentArr:1.2}),askingPreMoney:12,roundRaiseAmount:2});
const evidence=quotedText=>[{quotedText,id:'t1',locationValue:'p.2',materialTitle:'public example'}];
test('Negative controls: secondary, bounded, historical, conflicting and FX terms',()=>{
 for(const s of ['Revolut secondary share sale at a $45 billion valuation.', 'Series I fundraise of more than $6.5 billion at a $50B valuation.',
 'Series C round size $50M last year','We closed our Series A round at $24M pre-money valuation.',
 'We are raising $5M in a secondary share sale.', 'We have raised $16B at $126B post-money.', 'Raising $3M–$4M']){
  const q=quotes(evidence(s),'USD');assert.ok(!q.askingPreMoney&&!q.roundRaiseAmount,s)
 }
 assert.equal(disclosure(evidence('We are raising $5M in a secondary share sale.'),{companyName:'Secondary',stage:'Series A'}).round,undefined);
 const q=quotes(evidence('We raised £4m last year. Raising £5,987,618 at £24m pre-money.'),'GBP');
 near(q.roundRaiseAmount.amount,5.987618);near(q.askingPreMoney.amount,24);
 assert.ok(!quotes(evidence('Raising £4m'),'USD').roundRaiseAmount);
 assert.ok(!quotes([...evidence('Raising £4m'),...evidence('Raising £3m')],'GBP').roundRaiseAmount);
});
test('Infeasible round, boundary equality, small cheque precision and missing sources',()=>{
 const a=example();Object.assign(a.vcm,{projectedExitMetric:1,exitMultiple:2,exitYears:5,expectedFutureDilution:.2,baseDiscountRate:.25,annualFailureRate:0});
 assert.ok(valid(a));const y=price(a);near(y.vcm.impliedPostMoney,.524288);assert.equal(y.vcm.impliedPreMoney,null);assert.equal(y.vcm.requiredOwnershipPct,null);assert.ok(y.consensus.suppressed);assert.equal(y.footballField.find(x=>x.method==='vcm').enabled,false);assert.deepEqual(computeVcmTornado(a).bars,[]);
 for(const v of [0,1,1.5,2,2.000001]){
  const b=structuredClone(a);Object.assign(b.vcm,{projectedExitMetric:v,exitMultiple:1,expectedFutureDilution:0,baseDiscountRate:0});
  b.scenarios.forEach(s=>Object.assign(s,{exitValue:v,futureDilution:0}));b.scenarioDiscountRate=0;
  const p=price(b);for(const part of [p.vcm,p.scenarios]){if(v<=2)assert.equal(part.impliedPreMoney,null);else near(part.impliedPreMoney,.000001)}
  if(v<=2)assert.equal(p.vcm.requiredOwnershipPct,null)
 }
 assert.equal(valid({...a,roundRaiseAmount:.1}),false);
 assert.throws(()=>price({...a,roundRaiseAmount:.1}));
 const b=example(); Object.assign(b,{investmentAmount:.001,roundRaiseAmount:.002});Object.assign(b.vcm,{projectedExitMetric:.004,exitMultiple:1,exitYears:1,baseDiscountRate:0,annualFailureRate:0,expectedFutureDilution:0});
 const p=price(b);near(p.vcm.impliedPostMoney,.004);near(p.vcm.requiredOwnershipPct,25);assert.equal(p.consensus.verdict,'insufficient_data');
 assert.equal(price(example()).consensus.suppressed,true);
});
test('YC example: one $375k SAFE using $15M post cap, then assumed 20% new issuance',()=>{
 const a={...water({preMoneyValuation:20,investmentAmount:5}),safeNote:{amount:.375,valuationCap:15,discountPct:0},futureRounds:[],esopPoolPct:0};
 const legacy=waterfall(a);pct(legacy.safeOwnershipPct,100*.375/15.375*.8);
 a.safeNote.capBasis='post_money';pct(waterfall(a).safeOwnershipPct,2);
 a.safeNote.valuationCap=.375;assert.throws(()=>waterfall(a));
 a.safeNote.valuationCap=15;a.safeNote.discountPct=.5;pct(waterfall(a).safeOwnershipPct,100*.375/(10+.375)*.8)
});
test('SEC disclosures: three enterprise to equity bridges in GBP/EUR and Intel share price in USD',()=>{
 for(const [ccy,ev,cash,equity] of [['GBP',60.2,2.3,62.5],['GBP',10,.7,10.7],['EUR',477,45,522]]){
  const a=example();a.currency=ccy;Object.assign(a.comps,{metricValue:ev/5,peerMultiples:[4,5,6],preRoundNetCash:cash,illiquidityDiscountPct:0});
  near(price(a).comps.impliedPreMoneyMid,equity);
  a.comps.preRoundNetCash=undefined;assert.equal(price(a).comps.equityComparable,false);
  a.comps.preRoundNetCash=cash;a.comps.multipleBasis='forward';assert.equal(price(a).comps.enterpriseValueMid,null)
 }
 // Synthetic bridge isolates price/share on the issuance block, not the issuer's EV.
 const f=book({currency:'USD'});Object.assign(f.evBridge,{coreOperatingEv:5000,totalCash:0,interestBearingDebt:0,operatingLeaseLiabilities:0,nonconsolidatedInvestments:0,nolTaxAssets:0,contingentAndOtherClaims:0,noncontrollingInterests:0,hybridOptionClaimsValue:0,undilutedSharesM:214.776632});
 near(analyze(f,example()).evBridge.impliedValuePerShare,23.28,.000001);
 f.evBridge.undilutedSharesM=0;assert.equal(analyze(f,example()).evBridge.impliedValuePerShare,null);
});
test('EV bridge, share count, days of working capital and no double-counted hybrids',()=>{
 const f=book({currency:'GBP'});Object.assign(f.evBridge,{coreOperatingEv:80,annualRevenue:100,totalCash:12,interestBearingDebt:15,operatingLeaseLiabilities:4,nonconsolidatedInvestments:3,nolTaxAssets:1,contingentAndOtherClaims:2,noncontrollingInterests:1,hybridOptionClaimsValue:2,undilutedSharesM:100,dilutedSharesM:120});
 Object.assign(f.workingCapital,{annualRevenue:365,annualCogs:182.5,accountsReceivable:30,inventory:12,accountsPayable:17,deferredRevenue:10});
 const a=analyze(f,example());near(a.evBridge.impliedEquityValue,70);near(a.evBridge.impliedValuePerShare,.7);near(a.workingCapital.cashConversionCycleDays,20);near(a.workingCapital.netWorkingCapitalDays,15);
 f.evBridge.shareCountMethod='conversion_diluted';near(analyze(f,example()).evBridge.impliedValuePerShare,.6);
 f.evBridge.dilutedSharesM=99;assert.equal(analyze(f,example()).evBridge.impliedValuePerShare,null);
 f.evBridge.interestBearingDebt=null;assert.equal(analyze(f,example()).evBridge.impliedEquityValue,null);
});
test('Portfolio impossible ownership and invalid distribution blocked',()=>{
 const p={...fund(),portfolioCount:1,subscriptionLineMonths:12};const a=simulate(p);assert.equal(a.currentScenario.feasible,false);assert.equal(a.subscriptionLineAlert,null);assert.throws(()=>simulate({...p,writeOffRate:.7,outlierRate:.5}));
});
test('Saved service results and reloaded terms: GBP transaction, VC failure, post SAFE and holdings',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'pd-finance-audit-')); const app=await buildServer(dir,true);
 t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true})});
 const send=async(method,url,payload,expected=200)=>{
 const r=await app.inject({method,url,headers:{'x-proofdeck-client':'vc-web'},payload});
 assert.ok(expected===200?r.statusCode<300:r.statusCode===expected,url+' '+r.statusCode+' '+r.body.slice(0,150));return r.json()};
 const {dealId}=await send('POST','/v1/vc/companies',{name:'Monzo A replay',stage:'Series A',requestedCheckSize:1000000,actor:'Audit'});
 const path='/v1/vc/deals/'+dealId;const a=(await send('GET',path+'/valuation')).input;
 const vcm={...a.vcm,exitYears:5,baseDiscountRate:.25,annualFailureRate:0,exitMultiple:2,projectedExitMetric:1,expectedFutureDilution:.2};
 await send('PUT',path+'/valuation',{askingPreMoney:24,roundRaiseAmount:5.987618,investmentAmount:1,vcm});
 const p=(await send('GET',path+'/valuation')).output;near(p.askingPostMoney,29.987618);assert.equal(p.vcm.impliedPreMoney,null);
 await send('PUT',path+'/valuation',{roundRaiseAmount:.5},400);
 await send('PUT',path+'/waterfall',{safeNote:{capBasis:'post_money',amount:.375,discountPct:0,valuationCap:15},esopPoolPct:0});
 const w=await send('GET',path+'/waterfall');assert.equal(w.input.safeNote.capBasis,'post_money');pct(w.output.safeOwnershipPct,2.5*24/29.987618);pct(w.output.newInvestorFinalExitPct,p.reverseAsk.dilutedOwnershipAtExitPct)
});
test('Late series, scoring precision, probabilities, discounts and baseline scenarios',()=>{
 for(const stage of ['Series D','Series E','Series F','Series G','F轮']) assert.equal(valuation({stage}).vcm.exitYears,5);
 const x=example();x.screeningScore=51;
 near(price(x).scorecard.impliedPreMoneyMid,12*1.013);
 x.comps={...x.comps,metricValue:10,peerMultiples:[5.111,7.222],preRoundNetCash:-3,isMaComps:true,minorityDiscountPct:.3,illiquidityDiscountPct:.15};
 const out=price(x).comps;near(out.effectiveMedian,(5.111+7.222)/2*.7*.85);near(out.impliedPreMoneyMid,out.effectiveMedian*10-3);
 x.scenarios[0].probability=.35;assert.equal(valid(x),false);assert.throws(()=>price(x));
});
test('An oversized cheque preserves the disclosed raise, requires correction, then persists',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'pd-funding-'));const app=await buildServer(dir,true);
 t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true})});
 async function send(method,url,payload,code=200){
  const r=await app.inject({method,url,payload,headers:{'x-proofdeck-client':'vc-web'}});
  assert.ok(code===200?r.statusCode<300:r.statusCode===code,url+' '+r.statusCode+' '+r.body.slice(0,160));return r.json()
 }
 const {dealId}=await send('POST','/v1/vc/companies',{name:'Round check Ltd',stage:'Seed',requestedCheckSize:3000000,actor:'Audit'});
 const path='/v1/vc/deals/'+dealId;
 await send('POST',path+'/materials',{filename:'terms.md',contentBase64:Buffer.from('# Round check Ltd\n\nHQ London UK\n\n£2m seed round at £8m pre-money').toString('base64'),uploadedBy:'Audit'});
 await send('POST',path+'/claims/analyze',{actor:'Audit'});
 const a=await send('GET',path+'/valuation');assert.equal(a.input.modelWarning,'oversized_cheque');near(a.input.roundRaiseAmount,2);assert.equal(a.input.transactionSources.investmentAmount.kind,'assumption');
 await send('PUT',path+'/valuation',{investmentAmount:1});
 const b=await send('GET',path+'/valuation');assert.ok(!b.input.modelWarning);near(b.output.askingPostMoney,10);near(b.output.reverseAsk.ownershipAtAskPct,10);
 await send('PUT','/v1/vc/portfolio-simulator',{fundSize:50000000,portfolioCount:1,avgEntryPostMoney:10000000},400);
});
function audit(seed){
 let state=seed>>>0;const rng=()=>{state=(Math.imul(1664525,state)+1013904223)>>>0;return state/4294967296};
 let points=0;
 for(const [id,currency,pre,raise,post] of cases){
  const x={...example(),currency,askingPreMoney:pre,roundRaiseAmount:raise,investmentAmount:raise};
  const y=price(x);near(y.askingPostMoney,post,1e-7,id);pct(y.reverseAsk.ownershipAtAskPct,raise/post*100);
  const t=waterfall({...water({currency,preMoneyValuation:pre,investmentAmount:raise}),esopPoolPct:0,futureRounds:[]});
  near(t.headlinePostMoney,post);pct(t.newInvestorPostRoundPct,100*raise/post);
  for(let trial=0;trial<10;trial++){
   const check=raise*(.03+.95*rng()),d1=.1+.55*rng(),d2=.05+.6*rng(),keep=(1-d1)*(1-d2);
   x.investmentAmount=check;Object.assign(x.vcm,{expectedFutureDilution:1-keep,exitYears:1+Math.floor(8*rng()),exitMultiple:2+8*rng(),projectedExitMetric:post*(.01+rng()),baseDiscountRate:.05+.3*rng(),annualFailureRate:.2*rng()});
   const p=price(x);const r=p.reverseAsk;const h=x.vcm;const base=check/post;const frac=base*keep;
   pct(r.dilutedOwnershipAtExitPct,100*frac);near(r.requiredExitValue*frac,check*h.targetMoic,.000001);
   const pv=h.exitMultiple*h.projectedExitMetric*keep*((1-h.annualFailureRate)/(1+h.baseDiscountRate))**h.exitYears;
   near(p.vcm.impliedPostMoney,pv,.00001);if(pv>raise){near(p.vcm.impliedPreMoney,pv-raise,.00001);near(p.vcm.requiredOwnershipPct,100*check/pv)}else assert.equal(p.vcm.requiredOwnershipPct,null);
   const scenario=x.scenarios.reduce((sum,k)=>sum+k.probability*(1-k.futureDilution)*k.exitValue/(1+x.scenarioDiscountRate)**k.exitYears,0);
   near(p.scenarios.impliedPostMoney,scenario);if(scenario<=raise)assert.equal(p.scenarios.impliedPreMoney,null);
   const w={...water({currency,preMoneyValuation:pre,investmentAmount:check}),roundRaiseAmount:raise,esopPoolPct:.1,futureRounds:baseline(1-keep)};
   pct(waterfall(w).newInvestorFinalExitPct,r.dilutedOwnershipAtExitPct);
   const postPool=trial%2===0, ratio=frac*(postPool?.9:1),part=trial%3!==0,cap=trial%3===2?3:null;
   const pref=check*(1+.02*3),prior=check*rng(),senior=trial%4<2;
   const z=waterfall({...w,esopTiming:postPool?'post_money':'pre_money',futureRounds:[{name:'A',dilutionPct:d1},{name:'B',dilutionPct:d2}],participating:part,participationCapMultiple:cap,annualDividendPct:.02,holdingYears:3,priorLiquidationStack:prior,seniority:senior?'senior':'pari_passu'});
   pct(z.newInvestorFinalExitPct,100*ratio);
   for(const key of ['postRoundPct','finalExitPct'])near(z.capTable.reduce((n,c)=>n+c[key],0),100,.005*z.capTable.length+1e-6);
   let last=-1;
   for(const pt of z.curve){
    const e=pt.exitValue;assert.ok(pt.newInvestorPayoff>=last-.000001);last=pt.newInvestorPayoff;
    near(pt.newInvestorPayoff+pt.founderPayoff+pt.otherCommonAndPriorPayoff,e,.0000011);
    const paid=Math.min(pref,senior?e:e*pref/(pref+prior));
    const participating=paid+(part?ratio*Math.max(0,e-prior-pref):0);
    const pay=Math.max(Math.min(participating,cap?cap*check:Infinity),ratio*Math.max(0,e-prior));
    near(pt.newInvestorPayoff,pay,.0000012);assert.ok(pt.founderPayoff>=0&&pt.otherCommonAndPriorPayoff>=0);points++;
   }
   const g={...fund(),outlierRate:.03+rng()*.09,moderateExitMultiple:1+rng()*4,subscriptionLineMonths:1+Math.floor(24*rng()),reserveRatio:rng()*.75};
   const u=simulate(g),surv=1-g.writeOffRate,gm=(g.outlierRate*100+(surv-g.outlierRate)*g.moderateExitMultiple)*(1-g.reserveRatio+g.reserveRatio/(surv*g.followOnStepUp));
   near(u.currentScenario.grossMoic,gm);const gross=.8*gm;near(u.currentScenario.netTvpi,gross-.2*Math.max(0,gross-1));
   const factor=1+u.subscriptionLineAlert.withSubLineIrrPct/100,yrs=g.subscriptionLineMonths/12,net=gross-.03*yrs;
   near((factor**6+factor**(6-yrs))/2,net-.2*Math.max(0,net-1),.000051*6*(factor+.000051)**5);
  }
 }
 return points;
}
for(let i=1;i<=10;i++)test('round '+i+' | 10 public rounds + 100 varied structures',t=>{
 const seed=2026121600+i;const n=audit(seed);t.diagnostic('seed='+seed+' waterfall_points='+n);
});
