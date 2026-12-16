import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createTrial} from '../web.mjs'
const origin='http://127.0.0.1:5198'
const host=new URL(origin).host
async function newClient(app){
 const page=await app.inject({url:'/',headers:{host}})
 assert.equal(page.statusCode,200)
 const cookie=page.headers['set-cookie'].split(';')[0]
 const call=(url,method='GET',payload)=>app.inject({method,url,headers:{cookie,host,origin,'x-proofdeck-client':'vc-web'},payload})
 return {cookie,call}
}
test('Two visitors, two separate databases and case edits. Clearing one leaves the other intact.',async t=>{
 const app=await createTrial({origin})
 t.after(()=>app.close())
 const [a,b]=await Promise.all([newClient(app),newClient(app)])
 assert.notEqual(a.cookie,b.cookie)
 const dashboard='/v1/vc/dashboard'
 assert.equal((await app.inject({url:dashboard,headers:{host}})).statusCode,401)
 const [ca,cb]=await Promise.all([a,b].map(async x=>(await x.call('/v1/demo/uk/open','POST',{})).json().dealId))
 assert.ok(ca&&cb&&ca!==cb)
 const path='/v1/demo/uk/vc/deals/'+ca
 const answer='List unmatched accounts by contract ID.'
 assert.equal((await a.call(path+'/follow-up','PUT',{draft:answer})).json().draft,answer)
 assert.equal((await b.call(path+'/follow-up')).json().draft,null)
 assert.equal((await a.call(path+'/demo-finance','POST',{})).json().open,true)
 assert.equal((await b.call('/v1/demo/uk/vc/deals/'+cb+'/materials')).json().items.length,1)
 assert.equal((await a.call(path+'/materials')).json().items.length,2)
 for(const suffix of ['workspace','diagnostics','valuation','waterfall','forensics','decision-analysis','dd-workflow','dd-checklist','valuation-draft']){
   const r=await a.call(path+'/'+suffix)
   assert.equal(r.statusCode,200,suffix)
 }
 const split=await a.call('/v1/vc/intake/quick-triage','POST',{filename:'Example.txt',contentBase64:Buffer.from('Test company Limited\nSeed round. London B2B software.\nNovember 2026 MRR: GBP 90,000.\nRevenue GBP 1,080,000.').toString('base64'),actor:'QA'})
 assert.equal(split.statusCode,201,split.body.slice(0,120))
 const {dealId}=split.json()
 assert.ok(dealId)
 assert.equal((await a.call(dashboard)).json().items.length,1)
 assert.equal((await b.call(dashboard)).json().items.length,0)
 assert.notEqual((await b.call('/v1/vc/deals/'+dealId+'/workspace')).statusCode,200)
 assert.equal((await a.call('/v1/vc/deals/'+dealId+'/follow-up','PUT',{draft:'Please provide the basis.'})).statusCode,200)
 assert.equal((await a.call('/v1/vc/deals/'+dealId+'/follow-up')).json().draft,'Please provide the basis.')
 assert.equal((await a.call(path+'/follow-up')).json().draft,answer)
 assert.equal((await a.call('/v1/vc/portfolio-simulator')).statusCode,200)
 assert.equal((await a.call('/v1/vc/valuation-template.xlsx')).statusCode,200)
 assert.equal((await a.call('/v1/trial/clear','POST')).statusCode,200)
 assert.equal((await a.call(dashboard)).statusCode,401)
 assert.equal((await b.call('/v1/demo/uk/open','POST',{})).json().dealId,cb)
})
test('Trial boundaries and expiry',async t=>{
 const app=await createTrial({origin,ttl:1000,capacity:1})
 t.after(()=>app.close())
 const a=await newClient(app)
 assert.equal((await app.inject({url:'/',headers:{host}})).statusCode,503)
 for(const [url,method] of [['intake/wechat/files','GET'],['intake/feishu/start','POST'],['runtime-config','PUT'],['deals/any/external-dd','POST']]){
   assert.equal((await a.call('/v1/vc/'+url,method)).statusCode,403)
 }
 assert.equal((await app.inject({url:'/v1/vc/dashboard',headers:{host,cookie:a.cookie,origin:'https://example.org'}})).statusCode,403)
 assert.equal((await a.call('/package.json')).statusCode,404)
 assert.equal((await a.call('/data/uk/vc-web.sqlite')).statusCode,404)
 await new Promise(r=>setTimeout(r,1100))
 assert.equal((await a.call('/v1/vc/dashboard')).statusCode,401)
})
