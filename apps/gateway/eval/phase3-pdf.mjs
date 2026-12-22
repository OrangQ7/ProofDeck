/**
 * Replay the archived, displayed findings through today's deterministic validator.
 * This is NOT prompt replay, a new reviewer verdict or a model call. A new
 * import can renumber all refs, so never join across imports on E# or UUID.
 * node --require ./scripts/phase3-offline.cjs --import tsx apps/gateway/eval/phase3-pdf.mjs ../public ../phase2-local ../phase3-pdf
 */
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, basename, resolve } from "node:path";
import assert from "node:assert/strict";
import { counterCandidates, disputed, scopedConflicts } from "../src/modules/vc-screening/analyst-counterevidence.ts";
import { validLocator, validateRows } from "../src/modules/vc-screening/analyst-validation.ts";
import { passages } from "../src/modules/vc-screening/analyst-tools.ts";
import { prepareFinance } from "../src/modules/vc-screening/financial-review.ts";
import { version } from "../../../scripts/version.mjs";

assert.equal(process.argv.length, 5, "Expected corpus, evidence snapshot and separate private output directory");
const [corpus, snapshot, output] = process.argv.slice(2).map(p => resolve(p));
const history = join(corpus, "recheck");
const read = file => JSON.parse(readFileSync(file,"utf8").replace(/^\uFEFF/,""));
const digest = input => createHash("sha256").update(input).digest("hex");
const sha = file => digest(readFileSync(file));
const manifest = read(join(history,"manifest.json"));
const status = read(join(history,"status.json"));
const input = read(join(snapshot,"score.json"));
assert(status.done && status.action === "--recheck" && status.model === null);
assert.equal(status.rows.length,18);
assert.equal(new Set(status.rows.map(r=>r.key)).size,18);
assert.equal(Object.keys(manifest.fixtures).length,8);
for (const [file, hash] of Object.entries(manifest.fixtures)) {
  assert.equal(basename(file),file);
  assert.equal(sha(join(corpus,file)),hash);
}
const cases = new Map();
for (const [company, prefix] of manifest.questions) {
  const file = join(snapshot,prefix+".json");
  assert.equal(sha(file),input.scores.find(s=>s.prefix===prefix).pool);
  // Recreate current offsets and split-sentence markers, not the old
  // parser's chunk metadata. Require exactly the same eligible evidence.
  const saved=read(file).filter(validLocator);
  const pool=passages([...new Map(saved.map(p=>[p.item.id,p.item])).values()]).filter(validLocator);
  const identity=rows=>digest(JSON.stringify(rows.map(p=>[p.item.id,p.text])));
  assert.equal(identity(pool),identity(saved),"Archive no longer describes the same passages");
  assert(pool.every(p=>p.item.materialTitle.startsWith(prefix) && Object.hasOwn(manifest.fixtures,p.item.materialTitle)));
  cases.set(company.replace(" ","-"), {pool,book:prepareFinance(pool),conflicts:scopedConflicts(pool,[])});
}

function bind(s, original, prompt, pool) {
  // Trace back through the actual historical answer, not a shortest-fragment search.
  const old=prompt.find(p=>p.ref===original.ref);
  if (!old || old.file!==s.title || s.locationType!=="page" || old.location!==s.location ||
      !old.text.includes(s.quote) || (original.whole ? old.text : original.quote).trim()!==s.quote)
    return {code:"historical_binding"};
  const candidates=pool.filter(p=>p.item.materialTitle===s.title && p.item.locationType==="page" &&
    p.item.locationValue===s.location && p.text===old.text);
  if (candidates.length===1) return {ref:candidates[0].ref,method:"excerpt"};
  if (!candidates.length) return {code:"unmapped_excerpt"};
  // Duplicated adjustment lines can belong to two distinct accounting sections.
  // Require an unambiguous same-page preceding anchor in historical and current
  // text order. Missing repeats were restored in the new importer, so offsets drift.
  const preceding=prompt.filter(p=>p.file===old.file && p.location===old.location &&
    +p.ref.slice(1)<+old.ref.slice(1)).sort((a,b)=>+b.ref.slice(1)-+a.ref.slice(1));
  for (const anchor of preceding) {
    const matches=pool.filter(p=>p.item.materialTitle===s.title && p.item.locationValue===s.location && p.text===anchor.text);
    if (matches.length!==1) continue;
    const row=pool.indexOf(matches[0]);
    const section=candidates.filter(p=>pool.indexOf(p)>row && pool.indexOf(p)<=row+10);
    if (section.length===1) return {ref:section[0].ref,method:"anchor"};
    break;
  }
  return {code:"ambiguous_excerpt"};
}
const rows=[];
const leads=new Set();
const l4={scopedConflicts:[...cases.values()].reduce((sum,c)=>sum+c.conflicts.length,0),
  disputedFindings:0,findingsWithCandidates:0,candidateLinks:0,distinctCandidateExcerpts:0};
const probes={wrongPage:0,wrongFile:0,alteredDigit:0,missed:0,coincidentDigit:0};
const audit={baseline:status.build,build:version().id, model:null, calls:0, questions:status.rows.length,
  historicallyComplete:status.rows.filter(t=>t.valid).length, findings:0, mapped:0, accepted:0,
  citations:0, bound:0, byAnchor:0, acceptedOriginalCitations:0, extraContext:0, withheld:{}, classification:{}, l4, probes};
for (const {key,citations} of status.rows) {
  assert(/^[A-Za-z-]+$/.test(key));
  const task=read(join(history,key+".json"));
  assert(task.build===status.build && task.key===key && task.calls===0);
  const {pool,book,conflicts}=cases.get(key.slice(0,key.lastIndexOf("-")));
  const archive=rel=>{
    const path=join(corpus,rel);
    assert.equal(sha(path),manifest.replay[rel]);
    return read(path);
  };
  const draft=archive("responses/"+key+"-1.json");
  const submitted=[...draft.response.findings];
  const promptByRef=new Map();
  for (const t of task.result.traces) {
    const prompt=read(join(history,key+"-prompt-"+t.round+".json"));
    assert.equal(digest(prompt.system+"\n"+JSON.stringify(prompt.input)),t.digest);
    for (const p of prompt.input.excerpts) {
      if (promptByRef.has(p.ref)) assert.deepEqual(promptByRef.get(p.ref),p);
      promptByRef.set(p.ref,p);
    }
  }
  assert.equal(draft.digest, task.initialDigest);
  if (manifest.replay["edits/"+key+".json"]) {
    const edits=archive("edits/"+key+".json");
    submitted.push(...edits.checks.map(c=>c.replacement).filter(Boolean));
  }
  const prompt=Array.from(promptByRef.values());
  assert.equal(task.result.conflicts,0,"Known conflict list must also be rebased before comparison");
  assert.equal(citations,task.result.findings.flatMap(f=>f.sources).length);
  for (const [index,f] of task.result.findings.entries()) {
    const original=submitted.find(x=>x.kind===f.kind && x.analysis===f.analysis && x.verify===f.verify);
    assert.equal(original?.sources.length, f.sources.length);
    const bindings=f.sources.map((s,j)=>bind(s,original.sources[j],prompt,pool));
    const sources=f.sources.map((s,j)=>({ref:bindings[j].ref,quote:s.quote}));
    const failure=bindings.find(b=>b.code);
    const validate=refs=>validateRows([{kind:f.kind, analysis:f.analysis, verify:f.verify, sources:refs}],
      {sent:book.byRef, mode:task.request.mode, maxSources:original.sources.length>4?8:4,
        financialRows:book.facts, heldRefs:book.heldRefs}).find(r=>r.kind===f.kind);
    const slot=failure ?? validate(sources);
    const code=slot?.finding ? null : slot?.code ?? "no_result";
    const serialize=({title,location,locationType,quote})=>({file:title,page:location,type:locationType,quote});
    const historical=f.sources.map(serialize);
    const current=slot?.finding?.sources.map(serialize) ?? [];
    if (!code) assert.deepEqual(current.slice(0,historical.length),historical);
    const context=current.slice(historical.length);
    audit.findings++;
    audit.mapped+=Number(!failure);
    audit.citations+=bindings.length;
    audit.bound+=bindings.filter(b=>b.ref).length;
    audit.byAnchor+=bindings.filter(b=>b.method==="anchor").length;
    if (code) audit.withheld[code]=(audit.withheld[code]??0)+1;
    else {
      audit.accepted++;
      const finding=slot.finding;
      audit.classification[finding.basis]=(audit.classification[finding.basis]??0)+1;
      l4.disputedFindings+=Number(disputed(finding,conflicts).length>0);
      // These are pre-budget candidates, not reviewer conclusions.
      const [candidates]=counterCandidates(pool,[finding]);
      l4.findingsWithCandidates+=Number(candidates.length>0);
      l4.candidateLinks+=candidates.length;
      for (const p of candidates) leads.add(JSON.stringify([p.item.materialTitle,p.item.locationValue,p.text]));
      // Change only one attribute on an otherwise accepted reference. A number
      // present elsewhere in the same excerpt is not a fabricated quotation.
      for (const [i,s] of sources.entries()) {
        const p=book.byRef.get(s.ref);
        const probe=(name,change,want)=>{
          const altered=sources.map((row,j)=>j===i?{...row,...change}:row);
          if (validate(altered)?.code===want) probes[name]++;
          else probes.missed++;
        };
        probe("wrongPage",{page:String(Number(p.item.locationValue)+1)},"source_mismatch");
        probe("wrongFile",{file:"wrong-file.pdf"},"source_mismatch");
        const quote=s.quote.replace(/[0-9]/,n=>String((Number(n)+1)%10));
        if (quote!==s.quote) {
          if (p.text.includes(quote)) probes.coincidentDigit++;
          else probe("alteredDigit",{quote},"quote_mismatch");
        }
      }
      audit.acceptedOriginalCitations+=historical.length;
      audit.extraContext+=context.length;
    }
    rows.push({key,index,code,historical,context});
  }
}
assert.equal(audit.citations,156);
assert.equal(audit.findings,43);
l4.distinctCandidateExcerpts=leads.size;
audit.sourceSetSHA256=digest(JSON.stringify(rows.map(({historical,context})=>[historical,context])));
mkdirSync(output,{recursive:true});
writeFileSync(join(output,"private-replay.json"),JSON.stringify({audit,fixtures:manifest.fixtures,rows},null,2));
console.log(audit,rows.filter(r=>r.code).map(r=>[r.key,r.index,r.code]));
if (audit.bound!==audit.citations || probes.missed) process.exitCode=1;
