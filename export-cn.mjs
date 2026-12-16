import {buildServer} from './apps/gateway/scripts/vc-web-server.ts'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import assert from 'node:assert/strict'
const tmp=await mkdtemp(join(tmpdir(),'pd-demo-cn-'))
const srv=await buildServer(tmp)
async function call(p,post=false){
 const r=await srv.inject({url:'/v1/demo/'+p,method:post?'POST':'GET',headers:{'x-proofdeck-client':'vc-web'},payload:post?{}:undefined})
 assert.equal(r.statusCode,200,p+' '+r.body.slice(0,80))
 return r.json()
}
try{
 const {dealId}=await call('open',true), base='vc/deals/'+dealId+'/'
 const pages={},byId={},states=[]
 for(const i of [0,1]){
  if(i)assert((await call(base+'demo-finance',true)).open)
  const d={}
  for(const key of ['workspace','materials','screening-runs','dd-checklist','notes','valuation','diagnostics','dd-workflow','valuation-draft','decision-analysis','waterfall','forensics','follow-up'])d[key]=await call(base+key)
  states.push(d)
  console.log(i,Object.keys(d.workspace),Object.keys(d.workspace.evidence[0]),d.workspace.conflicts?.map(x=>x.members.map(m=>[m.normalizedValueNumeric,m.normalizedUnit,m.evidence[0]?.materialTitle])))
  for(const e of d.workspace.evidence){
   const k=e.materialTitle+'#'+e.locationValue
   if(!pages[k])pages[k]=await call('vc/evidence/'+e.id+'/original-page')
   byId[e.id]=k
  }
 }
 console.log(Object.keys(pages),states[1].workspace.mrrHistory,states[1].materials.items.map(x=>Object.keys(x)))
 await writeFile('case-cn.json',JSON.stringify({dealId,pages,byId,states}))
}finally{await srv.close();await rm(tmp,{recursive:true,force:true})}
