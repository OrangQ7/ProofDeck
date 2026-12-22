/** Optional local component test. Chromium never connects to a model or a user workspace. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {verifyRows} from '../scripts/scorecard.mjs';
import {version} from '../scripts/version.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require('playwright');
const {buildSync}=require('esbuild');
const folder=process.argv[2],run=verifyRows(folder);
const js=buildSync({stdin:{resolveDir:process.cwd(),contents:[
  'import React from "react"; import {flushSync} from "react-dom";',
  'import {createRoot} from "react-dom/client";',
  'import {AnalystResponse} from "./apps/vc-web/src/components/AnalystResponse.tsx";',
  'const root=createRoot(document.getElementById("case"));',
  'window.present=({r,zh,ids})=>{window.clicks=0;flushSync(()=>root.render(React.createElement(AnalystResponse,',
  '{result:r,zh,eligible:new Set(ids),onRetry(){window.clicks++},onEvidence(){}})))};'
].join('\n')},define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  jsx:'automatic',bundle:true,write:false,platform:'browser'}).outputFiles[0].text;
const browser=await chromium.launch({headless:true,executablePath:process.env.PD_TEST_CHROMIUM});
const errors=[];
let screens=0,retries=0,revocations=0;
try{
  const page=await browser.newPage({offline:true});
  await page.route('**/*',route=>route.abort());
  page.on('pageerror',e=>errors.push(e.name));
  page.setDefaultTimeout(4000);
  await page.setContent('<!doctype html><meta charset="utf-8"><aside class="copilot-drawer"><main id="case" style="padding:16px;overflow:auto"></main></aside>');
  await page.addStyleTag({path:'apps/vc-web/src/styles/app.css'});
  await page.addScriptTag({content:js});
  for(const width of [390,1366]){
    await page.setViewportSize({width,height:844});
    for(const item of run.rows){
      const {result:r}=JSON.parse(readFileSync(join(folder,item.key+'.json'),'utf8'));
      r.receipts=r.receipts.map(({status,model})=>({status,model}));
      const ids=[...r.matches,...[r.findings,r.differences,r.diligence,r.reconciliations,r.reconciliationIssues]
        .flatMap(items=>(items??[]).flatMap(row=>row.sources)),...(r.terms?.sources??[])].map(s=>s.evidenceId);
      for(const zh of [true,false]){
        await page.evaluate(args=>window.present(args),{r,zh,ids});
        const root=page.locator('#case');
        assert.equal(await root.locator('.analyst-response').count(),1);
        assert(await root.evaluate(el=>el.scrollWidth<=el.clientWidth+1),item.key+' overflow');
        const button=root.locator('.analyst-retry');
        const retry=!r.findings.length&&['timeout','provider_error','dns_error','invalid_response','review_failed','depth_incomplete'].includes(r.reason);
        assert.equal(await button.count(),retry?1:0);
        if(retry){
          const note=root.locator('.analyst-retry-note');
          assert(await note.isVisible());
          assert.match(await note.innerText(),zh?/可能产生 API 费用/:/API charges may apply/);
          assert.equal(await page.evaluate(()=>window.clicks),0);
          await button.click();
          assert.equal(await page.evaluate(()=>window.clicks),1);
          retries++;
        }
        if(ids.length){
          await page.evaluate(args=>window.present(args),{r,zh,ids:[]});
          assert.equal(await button.count(),0);
          assert.match(await root.innerText(),zh?/引用材料已更改/:/Sources changed/);
          revocations++;
        }
        screens++;
      }
    }
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({source:run.build,renderedBy:version().id,screens,retries,revocations,modelCalls:0}));
}finally{await browser.close()}
