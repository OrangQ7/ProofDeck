import { test } from 'node:test'
import assert from 'node:assert/strict'
import { channel } from 'node:diagnostics_channel'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isSolModel, vcTransportModel, VC_OPENAI_MODEL, VcOpenAIError } from '../apps/gateway/src/modules/vc-screening/openai-model.ts'
import { reviewDocument } from '../apps/gateway/src/modules/vc-screening/ai-import.ts'
import { OpenAiStructuredScreeningRuntime } from '../apps/gateway/src/modules/vc-screening/screening-agent-service.ts'
import { OpenAiPdfVisionProvider, VcPdfVisionParser } from '../apps/gateway/src/modules/vc-screening/pdf-vision-parser.ts'
import { VcCopilotService } from '../apps/gateway/src/modules/vc-screening/copilot-service.ts'

const sol = 'gpt-6.2-sol'
const snapshot = sol + '-2026-12-01'
const cfg = {provider:'openai', apiKey:'mock-only', model:'gpt-5.4-mini', baseUrl:'https://api.openai.com/v1', pdfVisionMode:'off'}
const slide = {filename:'test.pdf', pageNo:1, pngBuffer:Buffer.from('mock'), nativeText:''}
const signal = new AbortController().signal
const request = {dealIds:['x'], instruction:'Explain the risks', locale:'en'}
const copilot = () => new VcCopilotService({}, {company:()=>({runs:[],deal:{id:'x',companyName:'Test'},conflicts:[]})}, ()=>cfg)
const tasks = [
  ['import',()=>reviewDocument(cfg, 'mock', 0, signal), {company:'',round:'',kind:'other',facts:[]}, r=>r.model===snapshot],
  ['screening',()=>new OpenAiStructuredScreeningRuntime(cfg).evaluate({},signal), {ok:true}, r=>r.ok===true],
  ['pdf',()=>new OpenAiPdfVisionProvider(cfg).extractSlide(slide), 'body', r=>r==='body'],
  ['copilot',()=>copilot().propose(request), {reply:'ok',proposals:[]}, r=>r.engine==='openai:'+snapshot]
]
function response(model, result) {
  return Response.json({model,choices:[{message:{content:typeof result==='string'?result:JSON.stringify(result)}}],
    usage:{prompt_tokens:12,completion_tokens:3}}, {headers:{'x-request-id':'req_mock01'}})
}
const failure = code => e=>e instanceof VcOpenAIError && e.message===code && e.code===code && !e.message.includes('private')
test('Only exact Sol and real calendar-date Sol snapshots are accepted',()=>{
  assert.equal(VC_OPENAI_MODEL, sol)
  assert.ok(isSolModel(sol)&&isSolModel(snapshot))
  for(const value of [undefined,null,123,'gpt-6.2-sol-2026-02-29','gpt-6.2-sol-2026-11-31',sol+'-mini',sol+'-latest',sol+' ',cfg.model]) assert.equal(isSolModel(value),false)
  assert.equal(vcTransportModel({...cfg,model:'third-party'}),sol)
  assert.equal(vcTransportModel({...cfg,baseUrl:'https://mock.invalid/v1',model:'third-party'}),'third-party')
  assert.equal(vcTransportModel({...cfg,baseUrl:'https://mock.invalid/v1',model:'openai/gpt-5'}),sol)
})
for(const [name,invoke,result,valid] of tasks) {
  test(name+' pins the outgoing model, checks the receipt, and fails closed', async t=>{
    const events=[]
    const stream=channel('proofdeck.openai.receipt')
    const record=x=>events.push(x)
    stream.subscribe(record)
    t.after(()=>stream.unsubscribe(record))
    let next=()=>response(snapshot,result)
    const fetchMock=t.mock.method(globalThis,'fetch',async(url,init)=>{
      assert.equal(url,cfg.baseUrl+'/chat/completions')
      assert.equal(init.redirect,'error')
      const body=JSON.parse(init.body)
      assert.equal(body.model,sol)
      assert.equal(body.store,false)
      return next()
    })
    assert.ok(valid(await invoke()))
    assert.deepEqual(events,[{status:200,requestId:'req_mock01',model:snapshot,inputTokens:12,outputTokens:3}])
    for(const bad of [undefined,'gpt-6.1-terra','private body',sol+'-bad']) {
      next=()=>response(bad,result)
      await assert.rejects(invoke(),failure('model_mismatch'))
    }
    for(const [status,expected] of [[401,'auth'],[403,'auth'],[404,'model_unavailable'],[429,'rate'],[500,'provider']]){
      next=()=>new Response('private body',{status,headers:{'x-request-id':'private body'}})
      await assert.rejects(invoke(),failure(expected))
    }
    next=()=>Response.json({error:{code:'model_not_found',message:'private response_format'}},{status:400})
    await assert.rejects(invoke(),failure('model_unavailable'))
    next=()=>{throw Error('private detail')}
    await assert.rejects(invoke(),failure('provider'))
    assert.equal(fetchMock.mock.callCount(),12)
    assert.equal(events.length,12)
    assert.doesNotMatch(JSON.stringify(events),/private|mock-only|gpt-6\.1|test\.pdf/)
  })
}
test('Screening preserves usage even if model identity fails and retries schema on the same model only', async t=>{
  const requests=[],usage=[],receipts=[]
  const runtime=new OpenAiStructuredScreeningRuntime(cfg)
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    requests.push(JSON.parse(init.body))
    if(requests.length===1) return Response.json({error:{param:'response_format'}},{status:400})
    return response('wrong',{})
  })
  await assert.rejects(runtime.evaluate({},signal,u=>usage.push(u),r=>receipts.push(r)),failure('model_mismatch'))
  assert.deepEqual(requests.map(r=>[r.model,r.response_format.type]),[[sol,'json_schema'],[sol,'json_object']])
  assert.deepEqual(usage,[{inputTokens:12,outputTokens:3}])
  assert.deepEqual(receipts.map(r=>r.status),[400,200])
})
test('PDF parser stops at the first identity failure, never caches a bad page', async t=>{
  let model='wrong'
  const fetchMock=t.mock.method(globalThis,'fetch',async()=>response(model,'verified only'))
  const parser = new VcPdfVisionParser(new OpenAiPdfVisionProvider(cfg),{
    mode:'all',renderPage:async()=>slide.pngBuffer,extractNativePages:async()=>['text','other']
  })
  await assert.rejects(parser.parsePdfToMarkdown(slide.pngBuffer,'test.pdf'),failure('model_mismatch'))
  assert.equal(fetchMock.mock.callCount(),1)
  model=sol
  assert.match(await parser.parsePdfToMarkdown(slide.pngBuffer,'test.pdf'),/verified only/)
  assert.equal(fetchMock.mock.callCount(),3)
})
test('Failed Sol identity stops queued screening modules and is recorded as a single attempt', async t=>{
  const fetchMock=t.mock.method(globalThis,'fetch',async()=>response('gpt-6.1-terra',{}))
  const { buildServer } = await import('../apps/gateway/scripts/vc-web-server.ts')
  const dir=await mkdtemp(join(tmpdir(),'pd-sol-fixture-'))
  const app=await buildServer(dir)
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true})})
  async function call(url,payload,method=payload?'POST':'GET') {
    const res=await app.inject({url,payload,method,headers:{'x-proofdeck-client':'vc-web'}})
    assert.ok(res.statusCode<300,url+':'+res.statusCode)
    return res.json()
  }
  await call('/v1/vc/runtime-config',{...cfg,model:sol},'PUT')
  const {dealId}=await call('/v1/vc/companies',{name:'Fixture Co',stage:'Seed',actor:'QA'})
  const run=await call('/v1/vc/deals/'+dealId+'/screening-runs',{actor:'QA'})
  let state
  for(let i=0;i<60;i++){
    state=await call('/v1/vc/screening-runs/'+run.id)
    if(state.status==='failed') break
    await new Promise(resolve=>setTimeout(resolve,30))
  }
  assert.equal(state.status,'failed')
  assert.equal(state.result,null)
  assert.equal(state.errorSummary,'model_mismatch')
  assert.equal(state.usage.modelCalls,1)
  assert.equal(fetchMock.mock.callCount(),1)
  assert.ok(state.modules.length>1 && state.modules.every(m=>m.status==='failed' && m.errorCode==='model_mismatch'))
})
