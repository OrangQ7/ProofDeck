/**
 * Local evidence benchmark. Historical findings are counted separately from
 * current rule-based diligence questions. No model calls and no files written.
 * node --require ./scripts/phase3-offline.cjs --import tsx apps/gateway/eval/phase4-depth.mjs ../public ../phase2-local
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { version } from "../../../scripts/version.mjs";
import { reviewProject } from "../src/modules/vc-screening/analyst-service.ts";
import { passages } from "../src/modules/vc-screening/analyst-tools.ts";
import { kinds, validLocator } from "../src/modules/vc-screening/analyst-validation.ts";

assert.equal(process.argv.length,4,"Expected public corpus and archived evidence directories");
const [corpus,snapshot]=process.argv.slice(2).map(p=>resolve(p));
const history=join(corpus,"recheck");
const read=file=>JSON.parse(readFileSync(file,"utf8").replace(/^\uFEFF/,""));
const hash=v=>createHash("sha256").update(v).digest("hex");
const manifest=read(join(history,"manifest.json"));
const status=read(join(history,"status.json"));
const score=read(join(snapshot,"score.json"));
assert(status.done && status.model===null && status.action==="--recheck");
assert.equal(status.build,manifest.build);
assert.equal(status.sourceSHA256,manifest.sourceSHA256);
assert.equal(new Set(manifest.questions.map(([company])=>company)).size,5);
assert.equal(manifest.questions.length,5);
assert.equal(Object.keys(manifest.fixtures).length,8);
for(const [file,sha] of Object.entries(manifest.fixtures)){
  assert.equal(basename(file),file);
  assert.equal(hash(readFileSync(join(corpus,file))),sha,file);
}

function evidence(prefix){
  assert.match(prefix,/^[\w-]+$/);
  const file=join(snapshot,prefix+".json");
  assert.equal(hash(readFileSync(file)),score.scores.find(s=>s.prefix===prefix)?.pool,prefix);
  const saved=read(file).filter(validLocator);
  const items=[...new Map(saved.map(p=>[p.item.id,p.item])).values()];
  const pool=passages(items).filter(validLocator);
  const identity=list=>hash(JSON.stringify(list.map(p=>[p.item.id,p.text])));
  assert.equal(identity(pool),identity(saved),prefix+" evidence changed");
  assert(pool.length && pool.every(({item})=>item.materialTitle.startsWith(prefix) &&
    Object.hasOwn(manifest.fixtures,item.materialTitle)));
  return pool;
}

function samePage(s,p){
  return s.locationType==="page" && s.locationType===p.item.locationType &&
    s.location===p.item.locationValue && s.title===p.item.materialTitle &&
    typeof s.quote==="string" && s.quote.trim().length>=6 && p.text.includes(s.quote);
}

// Archived identifiers are specific to their import. Check exact wording
// at the right file/page in both the old prompt and the rebuilt evidence.
function historic(key,mode,pool){
  const matches=status.rows.filter(r=>r.key===key);
  assert.equal(matches.length,1,key);
  const [row]=matches;
  const task=read(join(history,key+".json"));
  assert(task.key===key && task.build===status.build && task.calls===0 && task.request.mode===mode);
  assert.equal(task.initialDigest,row.initialDigest);
  const archive=rel=>{
    const file=join(corpus,rel);
    assert.equal(hash(readFileSync(file)),manifest.replay[rel],rel);
    return read(file);
  };
  const draft=archive("responses/"+key+"-1.json");
  assert.equal(draft.digest,task.initialDigest);
  const answers=[...draft.response.findings];
  const edits="edits/"+key+".json";
  if(Object.hasOwn(manifest.replay,edits))
    answers.push(...archive(edits).checks.flatMap(c=>c.replacement?[c.replacement]:[]));
  const prompt=new Map();
  for(const trace of task.result.traces){
    assert(Number.isInteger(trace.round));
    const {system,input}=read(join(history,key+"-prompt-"+trace.round+".json"));
    assert.equal(hash(system+"\n"+JSON.stringify(input)),trace.digest,key);
    for(const p of input.excerpts){
      if(prompt.has(p.ref))assert.deepEqual(prompt.get(p.ref),p);
      prompt.set(p.ref,p);
    }
  }
  const findings=task.result.findings;
  let citations=0;
  for(const f of findings){
    assert(kinds[mode].includes(f.kind));
    const original=answers.find(a=>a.kind===f.kind && a.analysis===f.analysis && a.verify===f.verify);
    assert(f.sources.length && original?.sources.length===f.sources.length,key);
    for(const [i,s] of f.sources.entries()){
      const raw=original.sources[i];
      const p=prompt.get(raw.ref);
      assert(p && p.file===s.title && p.location===s.location && p.text.includes(s.quote),key);
      assert.equal((raw.quote ?? (raw.whole?p.text:"")).trim(),s.quote,key);
      assert(pool.some(q=>samePage(s,q) && q.text===p.text),key+" untraceable citation");
      citations++;
    }
  }
  assert.equal(citations,row.citations,key);
  return {complete:row.valid,kinds:findings.map(f=>f.kind),citations};
}

const normalize=q=>q.normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu,"");
function verifyQuestions(key,questions,pool){
  assert(Array.isArray(questions) && questions.length,key+" missing diligence questions");
  const seen=new Set();
  let links=0;
  for(const {topic,question,sources} of questions){
    assert(typeof topic==="string" && topic.trim() && typeof question==="string",key);
    const normalized=normalize(question);
    assert(normalized.length>=6 && !seen.has(normalized),key+" incomplete or repeated question");
    seen.add(normalized);
    assert(Array.isArray(sources) && sources.length,key+" question without evidence");
    for(const s of sources){
      assert(s.evidenceId && s.sourceVersionId && pool.some(p=>samePage(s,p) &&
        p.item.id===s.evidenceId && p.item.sourceVersionId===s.sourceVersionId &&
        (s.contentHash==null || p.item.contentHash===s.contentHash) && (s.ref==null || p.ref===s.ref)),
        key+" untraceable diligence source");
      links++;
    }
  }
  return links;
}

const rows=[],examples=[],documents=new Set();
const issuerQuestions=new Set(),wordings=new Set(),passageIds=new Set();
const totals={complete:0,historicFindings:0,historicCitations:0,questions:0,links:0,topics:Object.create(null)};
for(const [company,prefix] of manifest.questions){
  const pool=evidence(prefix);
  for(const p of pool)documents.add(p.item.materialTitle);
  for(const mode of ["thesis","challenge"]){
    const key=company.replaceAll(" ","-")+"-"+mode;
    assert.match(key,/^[A-Za-z-]+$/);
    const previous=historic(key,mode,pool);
    totals.complete+=Number(previous.complete);
    totals.historicFindings+=previous.kinds.length;
    totals.historicCitations+=previous.citations;
    const start=performance.now();
    const r=await reviewProject(pool,[],{mode,locale:"zh"},{provider:"local"});
    const elapsedMs=+(performance.now()-start).toFixed(2);
    assert(r.reason==="offline" && r.engine==="local" && !r.reviewedBy,key);
    for(const list of [r.traces,r.receipts,r.findings])assert.equal(list.length,0,key);
    const questions=r.diligence;
    if(questions===undefined){
      rows.push({key,previous,missingDiligence:true});
      continue;
    }
    const links=verifyQuestions(key,questions,pool);
    // The same issue can appear in both views. Count repeated appearances
    // separately from the number of distinct checks a team would actually do.
    for(const {question,sources} of questions){
      issuerQuestions.add(JSON.stringify([company,normalize(question)]));
      wordings.add(normalize(question));
      for(const s of sources)passageIds.add(JSON.stringify([s.sourceVersionId,s.evidenceId]));
    }
    totals.questions+=questions.length;
    totals.links+=links;
    const topics=questions.map(q=>q.topic);
    for(const topic of topics)totals.topics[topic]=(totals.topics[topic]??0)+1;
    rows.push({key,previous,topics,links,elapsedMs});
    const {topic,question,sources:[s]}=questions[examples.length%questions.length];
    examples.push({key,topic,question,id:s.evidenceId,file:s.title,page:s.location,excerpt:s.quote.slice(0,82)});
  }
}
assert.equal(documents.size,Object.keys(manifest.fixtures).length);
const missing=rows.filter(r=>r.missingDiligence).length;
totals.distinctCompanyQuestions=issuerQuestions.size;
totals.distinctWordings=wordings.size;
totals.distinctEvidenceBlocks=passageIds.size;
const timings=rows.flatMap(r=>r.elapsedMs==null?[]:[r.elapsedMs]).sort((a,b)=>a-b);
if(timings.length===10){
  totals.medianLocalMs=+((timings[4]+timings[5])/2).toFixed(2);
  totals.maxLocalMs=timings.at(-1);
}
console.log(JSON.stringify({build:version().id,baseline:status.build,model:null,calls:0,
  documents:documents.size,tasks:rows.length,missingDiligence:missing,totals,rows,examples}));
if(missing)process.exitCode=1;
