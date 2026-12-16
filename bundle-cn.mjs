import {build} from 'esbuild'
import {readFileSync,writeFileSync} from 'node:fs'
const css=['tokens','app','redesign','meeting','demo','web'].map(n=>readFileSync('apps/vc-web/src/styles/'+n+'.css','utf8')).join('\n')
const out=await build({entryPoints:['case-ui.tsx'],bundle:true,minify:true,format:'iife',platform:'browser',target:'es2022',jsx:'automatic',write:false,define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},outdir:'inline'})
const js=out.outputFiles.find(f=>f.path.endsWith('.js')).text.replaceAll(/<\/script/gi,'<\\/script')
const html=`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'">
<title>ProofDeck · 澄川云服 · 离线演示</title>
<style>${css}
${out.outputFiles.find(f=>f.path.endsWith('.css'))?.text||''}
body,#root{overflow:auto;height:auto;min-height:100vh}.cn{max-width:1180px;padding-top:22px}.cn-head,.cn-pair h2,.cn-pair label,.cn-doc>div{display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap}.cn-head{margin:24px 0 18px}.cn-head h1{font-size:26px;margin:0}.cn-head small{font-weight:400;font-size:16px;margin-left:6px}.cn-head span,.cn-head small,.cn-pair p,.cn footer{color:#50677a}.cn-pair{display:grid;grid-template-columns:1fr 1.15fr;gap:16px}.cn-pair .panel{padding:22px 24px}.cn-pair h2{font-size:16px;margin:0 0 13px}.cn-pair strong{font-size:25px;color:#16354a}.cn-pair p{font-size:14px;margin:8px 0 14px;line-height:1.75}.cn-pair input{width:100%;accent-color:#047461}.cn-pair label{font-size:14px}.cn footer{margin:22px 0 8px;font-size:12px}.cn-doc{width:min(790px,94vw);max-height:94dvh;overflow:auto;border:0;border-radius:14px;padding:20px;color:#12354a;margin:auto}.cn-doc::backdrop{background:#05182c99}.cn-doc blockquote{padding:12px;margin:16px 0;background:#f0f8f6;border-left:3px solid #007568}.cn .mrr-history{min-width:0}.cn .mrr-plot{min-width:0}.cn .followup{margin-bottom:16px}.cn .demo-line button{font-size:13px}.cn .followup textarea{font-size:15px;line-height:1.65}.cn .modal-panel{max-width:96vw}
@media(max-width:760px){.cn-pair{grid-template-columns:1fr}.cn-head{margin:16px 0}.cn-head h1{font-size:22px}.cn .mrr-history{grid-template-columns:minmax(0,1fr);padding:16px}.cn .uk-compare strong{font-size:17px}.cn .uk-compare>button{min-width:0;padding:10px}.cn .demo-line{gap:8px}.cn .demo-line button{padding:4px}.cn .demo-line b{margin-right:auto}.cn-doc{padding:14px}}
</style><body><div id="root">正在打开澄川云服。若没有显示，请下载 HTML 后使用 Chrome 或 Edge 打开。</div><script>${js}</script></body></html>`
if(/(?:[A-Z]:\\\\Users\\\\|sk-(?:proj-|ant-)?[A-Za-z0-9_]{32,})/i.test(html))throw Error('Check sensitive paths')
writeFileSync('ProofDeck-CN-Offline.html',html)
console.log(html.length)
