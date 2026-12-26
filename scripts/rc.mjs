/** Reproducible release verification, separate from historical raw-byte eval IDs. */
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync,lstatSync,existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {version} from './version.mjs';

const root = resolve(import.meta.dirname,'..');
const lockName='release-lock.json';
const lock=resolve(root,lockName);
const sha=data=>createHash('sha256').update(data).digest('hex');
const read=name=>readFileSync(resolve(root,name),'utf8');
const json=name=>JSON.parse(read(name));
const canonical=buf=> {
  // Normalize CRLF only in UTF-8 text. PDFs, even pure ASCII PDFs, are byte exact.
  const text=buf.toString('utf8');
  return buf.includes(0) || !Buffer.from(text).equals(buf) ? buf : text.replaceAll('\r\n','\n');
};
export function hashFile(name,buf){
  return sha(/\.(pdf|png|zip|jpeg|jpg|xlsx|woff2?)$/i.test(name) ? buf : canonical(buf));
}
function fingerprint(names){
  const files={};
  for(const name of [...names].sort()){
    if(!/^[a-zA-Z0-9_. @()/-]+$/.test(name)||name.startsWith('/')||name.split('/').some(p=>!p||p==='..'||p==='.')||
       name===lockName||Object.hasOwn(files,name)) throw Error('Invalid manifest entry');
    const path=resolve(root,name);
    if(!lstatSync(path).isFile())throw Error('Expected file: '+name);
    files[name]=hashFile(name,readFileSync(path));
  }
  const vc='apps/gateway/src/modules/vc-screening/';
  const extract=(name,re)=>{
    const found=read(vc+name+'.ts').replaceAll('\r\n','\n').match(re)?.[1];
    if(!found) throw Error('No version marker in '+name);
    return found;
  };
  const code = sha(JSON.stringify(files));
  return {
    format:1, release:'RC10-Blue', id:'RC10-Blue-'+code.slice(0,12), sourceSHA256:code,
    baseline:{repository:'OrangQ7/ProofDeck',commit:'fcc71d42e6b884e1f1836f6098bdaa7856ebe22d',
      tree:'dd1a4e746a4a1e8710c10cbe9dcca7be1be9ab5c',phase9:'06cdf372db04d9ab9987f7b92983dbe1302d9fb9',
      rc1:'b0b2d33be34108eca567a94d6ae2d29c72e40590',rc2:'c6ab36b1bbe2778558cfbff023f6354ae46c904c',
      rc3:'89b8a545acb874498a20d2e82d27e3993241e617',rc4:'2e12ae9059da5836283123a1181322af441cbc26',
      rc5Tree:'07dc0e0d9c172b6308be268fa6e7821e9dd2b124',rc6:'a52db6b51bed92a5081e368faac7d6c918db075ebb84f2aed684837d1b368e28',
      rc8:'e16c48ba3909d439bbafc9adef359de445aab353',rc9:'ea80b0a4e8df08c4644b16230436da83acdfc95e',
      rc10:'5478ba4f97ec030511a622c4c78e4aede7d99253'},
    packageLock:files['package-lock.json'], testedRuntime:{node:'v24.14.1',npm:'11.11.0',platform:'win32',arch:'x64'},
    schema:json('apps/gateway/drizzle/meta/_journal.json').entries.at(-1).tag,
    model:extract('openai-model',/const VC_OPENAI_MODEL = "([^"]+)"/),
    businessFacts:extract('business-facts',/const BUSINESS_FACT_VERSION\s*=\s*"([^"]+)"/),
    claimExtractor:extract('claim-service',/const CLAIM_EXTRACTOR_VERSION = "([^"]+)"/),
    prompts:{screening:extract('screening-agent-service',/const SCREENING_PROMPT_VERSION = "([^"]+)"/),
      analysis:sha(extract('analyst-service',/(const tasks = [\s\S]+?const directions = [\s\S]+?\.join\("\\n"\);)/)),
      review:sha(extract('analyst-service',/(const auditInstructions = [\s\S]+?\.join\("\\n"\);)/)),
      import:sha(extract('ai-import',/(const instructions = [\s\S]+?)\nconst norm=/))},
    files
  };
}
export function verifyRelease({installed=true}={}){
  const expected=json(lockName);
  const actual=fingerprint(Object.keys(expected.files));
  const changes=Object.keys(actual.files).filter(f=>actual.files[f]!==expected.files[f]);
  if(changes.length)throw Error('Release file mismatch: '+changes.join(', '));
  if(JSON.stringify(expected)!==JSON.stringify(actual))throw Error('Release metadata differs');
  const build=version();
  if(Object.keys(build.files).some(f=>!Object.hasOwn(expected.files,f)))throw Error('Extra application source detected');
  const dependencies=json('package-lock.json').packages;
  let validated=0;
  if(installed){
    const matches=(arr,s)=>!arr||arr.includes(s);
    for(const [dir,record] of Object.entries(dependencies)){
      if(!dir||!matches(record.os,process.platform)||!matches(record.cpu,process.arch))continue;
      const name=dir+'/package.json';
      if(record.optional && !existsSync(resolve(root,name)) && process.platform!=='win32')continue;
      if(!existsSync(resolve(root,name))||json(name).version!==record.version)throw Error('Reinstall with npm ci: '+dir);
      validated++;
    }
  }
  return {id:actual.id,sha256:actual.sourceSHA256,rawBuild:build.id,files:Object.keys(actual.files).length,
    validatedPackageVersions:validated,node:process.version,platform:process.platform,arch:process.arch,
    matchesTestedNode:process.version===actual.testedRuntime.node,model:actual.model,schema:actual.schema,prompts:actual.prompts};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const arg=process.argv[2];
  if(arg==='--lock'){
    const names=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(f=>f&&f!==lockName);
    if(!names.includes('scripts/rc.mjs'))throw Error('Stage release sources first');
    writeFileSync(lock,JSON.stringify(fingerprint(names),null,2)+'\n');
  }else if(arg && arg!=='--source-only')throw Error('Expected --source-only or --lock');
  console.log(JSON.stringify(verifyRelease({installed:arg!=='--source-only'}),null,2));
}
