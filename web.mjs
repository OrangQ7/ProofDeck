// ProofDeck Web · isolated trial sessions for a single Node host.
// Never serve the repository, personal workspace or a Vite development server.
import Fastify from 'fastify'
import { randomBytes } from 'node:crypto'
import { readFile, mkdir, mkdtemp, rm, readdir, stat } from 'node:fs/promises'
import { join,resolve,extname } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react'

const base=import.meta.dirname
const dist=join(base,'web-dist')
export async function compile(){
  await build({root:join(base,'apps/vc-web-blue'),publicDir:false,envFile:false,configFile:false,plugins:[react()],
    logLevel:'warn',define:{'import.meta.env.PD_WEB':'true'},build:{outDir:dist,emptyOutDir:true,chunkSizeWarningLimit:1500}})
}
const types={'.js':'application/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.woff2':'font/woff2'}
export async function createTrial({origin,ttl=60*60*1000,capacity=20}){
  const remote=new URL(origin).protocol==='https:'
  if(!remote&&!/^http:\/\/(127\.0\.0\.1|localhost):[0-9]+$/.test(origin))throw Error('Set an HTTPS public origin or use loopback')
  if(origin!==new URL(origin).origin)throw Error('Use only scheme and host as origin')
  for(const k of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','NXCORE_AI_API_KEY','NXCORE_AI_BASE_URL','NXCORE_AI_MODEL','PROOFDECK_API_TOKEN'])delete process.env[k]
  process.env.NXCORE_VC_PDF_VISION='off'
  const {buildServer}=await import('./apps/gateway/scripts/vc-web-server.ts')
  const app=Fastify({logger:false,bodyLimit:112*1024*1024,requestTimeout:90000})
  const pool=new Map()
  const cookie=remote?'__Host-pdtrial':'pdtrial'+new URL(origin).port
  const root=join(tmpdir(),'proofdeck-trial-v1')
  await mkdir(root,{recursive:true,mode:0o700})
  // Remove abandoned sessions from an earlier unclean shutdown. Never touch personal data.
  for(const name of await readdir(root)){
    if(!/^trial-[a-zA-Z0-9]{6}$/.test(name))continue
    const dir=join(root,name)
    const age=Date.now()-(await stat(join(dir,'vc-web.sqlite')).catch(()=>stat(dir))).mtimeMs
    if(age>24*3600*1000)await rm(dir,{recursive:true,force:true,maxRetries:2}).catch(()=>{})
  }
  async function dispose(id,s){
    if(pool.get(id)!==s)return
    pool.delete(id)
    await s.tail
    if(s.api)await s.api.close()
    if(s.dir)await rm(s.dir,{recursive:true,force:true,maxRetries:4,retryDelay:200})
  }
  async function clean(){
    for(const [id,s] of pool)if(!s.pending&&Date.now()-s.touched>=ttl)await dispose(id,s)
  }
  const clock=setInterval(()=>clean().catch(()=>console.error('Trial cleanup failed')),60000)
  clock.unref()
  app.addHook('onClose',async()=>{clearInterval(clock);await Promise.all([...pool].map(([k,v])=>dispose(k,v)))})
  app.addHook('onRequest',async(req,reply)=>{
    reply.headers({'x-content-type-options':'nosniff','referrer-policy':'no-referrer','x-frame-options':'DENY',
      'cache-control':'private, no-store','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"})
    if(req.headers.host!==new URL(origin).host||req.headers.origin&&req.headers.origin!==origin)return reply.code(403).send({error:'Origin mismatch'})
    if(req.url.startsWith('/v1/')&&(req.headers['sec-fetch-site']==='cross-site'||(req.method!=='GET'&&req.headers['x-proofdeck-client']!=='vc-web')))return reply.code(403).send({error:'Use the workspace'})
  })
  const key=req=>req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(cookie+'='))?.slice(cookie.length+1)
  function setCookie(reply,id){
    reply.header('Set-Cookie',cookie+'='+id+'; Path=/; HttpOnly; SameSite=Lax'+(remote?'; Secure':'')+(id?'':'; Max-Age=0'))
  }
  app.get('/health',async()=>({ok:true}))
  app.get('/favicon.ico',async(_,r)=>r.code(204).send())
  app.get('/assets/:file',async(req,r)=>{
    const file=req.params.file
    if(!/^[a-zA-Z0-9_.-]+$/.test(file)||!types[extname(file)])return r.code(404).send()
    const buf=await readFile(join(dist,'assets',file)).catch(()=>null)
    if(!buf)return r.code(404).send()
    return r.header('cache-control','public,max-age=31536000,immutable').type(types[extname(file)]).send(buf)
  })
  for(const path of ['/','/demo','/workspace'])app.get(path,async(req,reply)=>{
    await clean()
    const s=pool.get(key(req))
    if(s)s.touched=Date.now()
    else{
      if(pool.size>=capacity)return reply.code(503).type('text/plain').send('All trial workspaces are in use. Please try again later.')
      const id=randomBytes(32).toString('hex')
      pool.set(id,{touched:Date.now(),tail:Promise.resolve(),pending:0,bytes:0})
      setCookie(reply,id)
    }
    return reply.type('text/html; charset=utf-8').send(await readFile(join(dist,'index.html')))
  })
  app.all('/v1/*',async(req,reply)=>{
    const id=key(req),s=pool.get(id)
    if(!s||(!s.pending&&Date.now()-s.touched>=ttl)){
      if(s)await dispose(id,s)
      return reply.code(401).send({error:'Trial expired. Reload to start again.'})
    }
    const path=req.url.split('?')[0]
    if(path==='/v1/trial/clear'&&req.method==='POST'){
      await dispose(id,s)
      setCookie(reply,'')
      return {ok:true}
    }
    if(!/^\/v1\/(?:vc\/[\w./-]+|demo\/(?:uk\/)?(?:open|reset|vc\/[\w./-]+))$/.test(path)||path.includes('..')||
       /\/(?:external-dd|intake\/(?!quick-triage$))/.test(path)||path.endsWith('/runtime-config')&&req.method!=='GET')
       return reply.code(403).send({error:'Unavailable in web trial'})
    if(s.pending>=35)return reply.code(429).send({error:'Please wait for the previous request.'})
    const bytes=Number(req.headers['content-length'])||Buffer.byteLength(JSON.stringify(req.body??''))
    if(s.bytes+bytes>256*1024*1024)return reply.code(413).send({error:'Trial upload limit reached'})
    s.bytes+=bytes
    s.touched=Date.now()
    s.pending++
    const work=s.tail.then(async()=>{
      if(!s.api){
        s.dir??=await mkdtemp(join(root,'trial-'))
        s.api=await buildServer(s.dir,true,true)
        await s.api.ready()
      }
      const headers={'x-proofdeck-client':'vc-web','x-proofdeck-actor':String(req.headers['x-proofdeck-actor']||'Analyst').slice(0,500)}
      return s.api.inject({method:req.method,url:req.url,headers,...(req.body!==undefined?{payload:req.body}:{})})
    })
    s.tail=work.then(()=>{},()=>{})
    try{
      const res=await work
      for(const h of ['content-type','content-disposition'])if(res.headers[h])reply.header(h,res.headers[h])
      if(res.statusCode>=500)return reply.code(500).send({error:'Processing failed. Please check the file or retry.'})
      return reply.code(res.statusCode).send(res.rawPayload)
    }finally{s.touched=Date.now();s.pending--}
  })
  return app
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(!process.argv.includes('--serve'))await compile()
  if(!process.argv.includes('--build')){
    try {
      await readFile(join(dist,'index.html'))
    } catch (error) {
      throw new Error('Trial UI is missing or unreadable. Run npm run web:build before npm run web:serve.', {cause:error})
    }
    const port=Number(process.env.PORT||5198)
    const origin=process.env.PUBLIC_ORIGIN||'http://127.0.0.1:'+port
    if(process.env.PUBLIC_ORIGIN && !process.env.PUBLIC_ORIGIN.startsWith('https://'))throw Error('PUBLIC_ORIGIN must use HTTPS')
    const app=await createTrial({origin})
    await app.listen({host:process.env.PUBLIC_ORIGIN?'0.0.0.0':'127.0.0.1',port})
    console.log('ProofDeck Web  '+origin)
    for(const sig of ['SIGINT','SIGTERM'])process.once(sig,async()=>{await app.close();process.exit(0)})
  }
}
