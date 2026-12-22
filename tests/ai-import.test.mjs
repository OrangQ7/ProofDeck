import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {buildServer} from '../apps/gateway/scripts/vc-web-server.ts'
const post='/v1/vc/imports/ai-review', config='/v1/vc/runtime-config'
const name='Mallow Labs Ltd'
const base='https://mock.invalid/v1'
const file=(s)=>({filename:'pitch.txt',contentBase64:Buffer.from(s).toString('base64')})
const sample=file([name,'Seed','Raising GBP 3400000','October 2026 ARR: GBP 2,460,000','Target gross margin: 82%','The average customer has annual revenue of £6m.','The addressable market has 38,000 customers.'].join('\n\n'))
const doc={company:name,companyQuote:name,round:'Seed',roundQuote:'Seed',kind:'deck',facts:[
 {metric:'funding_raised',value:'GBP 3400000',quote:'Raising GBP 3400000',basis:'ask'},
 {metric:'gross_margin',value:'82%',quote:'Target gross margin: 82%',basis:'forecast'},
 {metric:'revenue',value:'£6m',quote:'The average customer has annual revenue of £6m.',basis:'third_party'},
 {metric:'customer_count',value:'38,000',quote:'The addressable market has 38,000 customers.',basis:'third_party'},
 {metric:'valuation',value:'£35m',quote:'Valuation £35m',basis:'ask'},
 {metric:'arr',value:'460,000',quote:'October 2026 ARR: GBP 2,460,000',basis:'reported'}
]}
async function setup(t){
 const root=await mkdtemp(join(tmpdir(),'pd-review-'))
 const app=await buildServer(root)
 const original=globalThis.fetch
 t.after(async()=>{globalThis.fetch=original;await app.close();await rm(root,{recursive:true,force:true})})
 const req=async(url,payload,code=200)=>{
  const res=await app.inject({method:!payload?'GET':url===config?'PUT':'POST',url,payload,headers:{'x-proofdeck-client':'vc-web'}})
  assert.equal(res.statusCode,code,res.body.slice(0,250))
  assert.ok(!res.body.includes('private-fixture-key'))
  return res.json()
 }
 const settings={provider:'openai',model:'gpt-6.2-sol',baseUrl:base,apiKey:'private-fixture-key',pdfVisionMode:'off'}
 const {revision}=await req(config,settings)
 return {req,revision,root,settings}
}
const mock=(d=doc)=>async()=>Response.json({model:'gpt-6.2-sol',choices:[{message:{content:JSON.stringify(d)}}]})
test('Import is grounded, tied to bytes, and preserves qualifiers after filing',async t=>{
 const {req,revision}=await setup(t)
 let n=0
 globalThis.fetch=async(url,options)=>{
  assert.equal(url,base+'/chat/completions');assert.equal(options.headers.authorization,'Bearer private-fixture-key')
  assert.equal(options.redirect,'error');n++;return mock()()
 }
 const {review,ticket}=await req(post,{revision,...sample})
 assert.equal(review.rejected,2)
 assert.equal(review.facts.length,4)
 assert.equal(review.facts[0].amount,3400000)
 const id=(await req('/v1/vc/companies',{name,stage:'Seed',actor:'QA'},201)).dealId
 const path='/v1/vc/deals/'+id
 await req(path+'/materials',{...file('substituted'),uploadedBy:'QA',aiTicket:ticket},409)
 await req(path+'/materials',{...sample,uploadedBy:'QA',aiTicket:ticket},201)
 await req(path+'/claims/analyze',{actor:'QA'},201)
 const ws=await req(path+'/workspace')
 assert.equal(ws.importReviews[0].review.facts[1].basis,'forecast')
 assert.ok(!ws.operatingFacts.some(f=>[82,6000000,38000].includes(f.amount)))
 assert.equal(n,1)
})
test('No cross-provider key reuse, no key file, session clear and stale request rejected',async t=>{
 const {req,revision,settings,root}=await setup(t)
 await req(config,{...settings,apiKey:'',baseUrl:'https://other.invalid'},400)
 await req(config,{...settings,baseUrl:'http://remote.invalid'},400)
 await req(config,{...settings,provider:'anthropic',apiKey:''},400)
 await assert.rejects(()=>readFile(join(root,'runtime-config.json')),{code:'ENOENT'})
 const local=await req(config,{provider:'local'})
 assert.equal(local.hasApiKey,false)
 await req(post,{...sample,revision},409)
})
test('Claude adapter, unknown company, no made up round, and visible truncation',async t=>{
 const {req,settings}=await setup(t)
 const rt=await req(config,{...settings,provider:'anthropic',baseUrl:'https://claude.invalid'})
 globalThis.fetch=async(url,options)=>{
  assert.equal(url,'https://claude.invalid/v1/messages')
  assert.equal(options.headers['x-api-key'],settings.apiKey)
  assert.ok(options.body.length<67000)
  return Response.json({content:[{type:'text',text:JSON.stringify(doc)}]})
 }
 const {review}=await req(post,{revision:rt.revision,...file('x'.repeat(90000))})
 assert.equal(review.company,null);assert.equal(review.round,null);assert.equal(review.partial,true)
 assert.equal(review.facts.length,0)
})
test('Provider errors, malformed output, empty documents fail closed with no leaked body',async t=>{
 const {req,revision}=await setup(t)
 for(const status of [401,429,500]){
  globalThis.fetch=async()=>new Response('private-fixture-key',{status})
  await req(post,{...sample,revision},422)
 }
 globalThis.fetch=mock({garbage:true})
 await req(post,{...sample,revision},422)
 let n=0;globalThis.fetch=async()=>{n++;return mock()()}
 await req(post,{...file('  '),revision},422)
 assert.equal(n,0)
})
test('No paid import on the demo or free trial',async t=>{
 const {req,revision}=await setup(t)
 await req('/v1/demo/open',{})
 await req('/v1/demo/vc/imports/ai-review',{...sample,revision},404)
 const work=await mkdtemp(join(tmpdir(),'pd-web-'))
 const app=await buildServer(work,true,true)
 try{
  assert.equal((await app.inject({method:'POST',url:post,payload:sample})).statusCode,404)
 }finally{await app.close();await rm(work,{recursive:true,force:true})}
})

test('Desktop mode switch suspends AI, rejects stale tabs, resumes in memory and forgets on clear',async t=>{
 const {req,revision,settings}=await setup(t)
 let calls=0
 globalThis.fetch=async(...args)=>{calls++;return mock()(...args)}
 const paused=await req(config,{action:'pause',revision})
 assert.equal(paused.provider,'local')
 assert.equal(paused.hasApiKey,false)
 assert.equal(paused.pausedModel,settings.model)
 assert.equal(paused.baseUrl,'')
 await req(post,{...sample,revision},409)
 await req(config,{action:'resume',revision},409)
 assert.equal(calls,0)
 const live=await req(config,{action:'resume',revision:paused.revision,baseUrl:'https://other.invalid'})
 assert.equal(live.hasApiKey,true)
 assert.equal(live.baseUrl,settings.baseUrl)
 assert.equal(live.pausedModel,undefined)
 assert.equal(calls,0)
 await req(post,{...sample,revision:live.revision})
 assert.equal(calls,1)
 const again=await req(config,{action:'pause',revision:live.revision})
 const clear=await req(config,{provider:'local',revision:again.revision})
 await req(config,{action:'resume',revision:clear.revision},409)
 assert.equal(clear.pausedModel,undefined)
 assert.equal(calls,1)
})
