// Optional browser campaign. Requires web:build, Playwright Chromium and
// PROOFDECK_PUBLIC_PDFS. Run with node --import tsx tests/phase9-browser.mjs.
// Each iteration uses a new web-trial visitor. Only loopback requests are allowed.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import {strict as assert} from "node:assert";
import {join} from "node:path";
const require=createRequire(import.meta.url);
const {chromium}=require("playwright");
assert.ok(process.env.PROOFDECK_PUBLIC_PDFS);
delete process.env.OPENAI_API_KEY;
const {createTrial}=await import("../web.mjs");
const origin="http://127.0.0.1:5296",app=await createTrial({origin});
await app.listen({host:"127.0.0.1",port:5296});
let browser,page;
try{
browser=await chromium.launch({headless:true});

const {readFile}=await import('node:fs/promises');
const {version}=await import('../scripts/version.mjs');
const build=version().id;
const manifest=await readFile(new URL("../apps/gateway/eval/public-analyst.ts",import.meta.url),"utf8");
const hashes=new Map([...manifest.matchAll(/"([^"\n]+\.pdf)"\s*:\s*"([a-f0-9]{64})"/g)].map(m=>[m[1],m[2]]));
const docs=[
["GitLab_Earnings_Release_2026-12-01.pdf","GitLab","Revenue","closing cash"],
["Li_Auto_Financial_Results_2026-11-25.pdf","Li Auto","Vehicle margin","free cash flow"],
["Hesai_Group_Financial_Results_2026-11-10.pdf","Hesai","Net income","lidar shipments"],
["CrowdStrike_Earnings_Release.pdf","CrowdStrike","Stock-based compensation","operating margin"],
["a-financialreports.pdf","Hugy","Operating expenses","Shareholder loans"]
];
for(let n=0;n<20;n++){
 const lang=n%2?"en":"zh", zh=lang==="zh";
 const variant=Math.floor(n/5);
 const width=[390,768,1024,1366][(n%5+variant)%4];
 const [filename,name,q1,q2]=docs[n%5];
 const context=await browser.newContext({viewport:{width,height:width===390?844:900}});
 const errors=[];
 page=await context.newPage();
 page.setDefaultTimeout(11000);
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',r=>{if(r.status()>=400)errors.push(r.status()+" "+r.url().split('/').at(-1))});
 await page.route("**/*",r=>r.request().url().startsWith(origin+"/")?r.continue():r.abort());
 const btn=name=>page.getByRole("button",{name,exact:true});
 await page.goto(origin+"/workspace?lang="+lang);
 await page.locator('input[type="file"].hidden-input').first().waitFor({state:"attached"});
 page.on('dialog',d=>d.type()==="confirm"?d.accept():d.dismiss());
 const longname=name.replace(" ","_")+"_Condensed_Consolidated_Statements_Of_Operations_And_Cash_Flows_With_Notes_"+(n+1)+"_"+filename;
 const file=join(process.env.PROOFDECK_PUBLIC_PDFS,filename);
 const buffer=await readFile(file);
 assert.equal(createHash("sha256").update(buffer).digest("hex"),hashes.get(filename));
 await page.locator('input[type="file"].hidden-input').first().setInputFiles({name:width<800?longname:filename,mimeType:"application/pdf",buffer});
 await page.locator("#import-name").fill(name+" Report "+(n+1));
 await page.locator("#import-stage").selectOption("Series C");
 await page.locator(".import-panel button[type=submit]").click();
 await btn(zh?"项目分析":"Analyze deal").click();
 const wait=page.waitForResponse(r=>r.url().endsWith("/analysis")&&r.request().method()==="POST");
 if(variant===0||variant===3){
   await page.locator(".copilot-foot textarea").fill(variant===0?q1:q2);
   await btn(zh?"发送":"Send").click();
 }else{
   await page.locator(".analyst-actions button").filter({hasText:variant===1?(zh?"反方审查":"Bear case"):(zh?"投资逻辑":"Thesis")}).click();
 }
 const result=await (await wait).json();
 assert.equal(result.reason,"offline");assert.equal(result.receipts.length,0);
 const link=page.locator(".analyst-source:visible").first();
 const citation=await link.locator("b").innerText();
 const sourcePage=citation.match(/(?:第 |p\. )(\d+)(?: 页)? ↗$/)?.[1];
 assert.ok(sourcePage);
 await link.click();
 const head=page.locator(".drawer-panel .drawer-head").last();
 await head.waitFor();
 const close=head.locator("button").first();const box=await close.boundingBox();
 assert.ok(box&&box.x>=0&&box.x+box.width<=width,JSON.stringify({width,box}));
 const pdf=page.locator(".drawer-panel").getByRole("button",{name:/PDF.*\d+/i}).first();
 const label=await pdf.innerText();
 assert.equal(label.match(/\d+/)?.[0],sourcePage);
 await pdf.click();
 await page.locator(".drawer-panel img").first().waitFor({timeout:22000});
 if (n%2===0) await page.keyboard.press('Escape');else await close.click();
 await head.waitFor({state:"hidden",timeout:4000});
 assert.deepEqual(errors,[]);
 assert.equal(version().id,build);
 console.log(JSON.stringify({ui:n+1,build,lang,width,name,variant,label}));
 await context.close();
}
} catch(e){
 console.error("Browser round failed",page?.isClosed()?"after close":"in workspace");
 throw e;
} finally {await browser?.close();await app.close()}
