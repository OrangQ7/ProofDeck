import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const root=resolve(import.meta.dirname,'..');
const digest=b=>createHash('sha256').update(b).digest('hex');
export function version(){
  const files={};
  function collect(dir){
    for(const entry of readdirSync(join(root,dir),{withFileTypes:true}).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)){
      if(entry.isSymbolicLink()||entry.name.startsWith('.')||['node_modules','data','dist','web-dist','uploads'].includes(entry.name)) continue;
      const rel=(dir?dir+'/':'')+entry.name;
      if(entry.isDirectory()){
        if(dir || ['apps','scripts','tests','examples'].includes(entry.name)) collect(rel);
      } else if(entry.isFile() && /\.(?:mjs|cjs|[tj]sx?|py|html|css|sql|json|pdf|md|svg|txt|csv|xlsx)$/.test(entry.name)){
        if (!dir && !/\.(mjs|cjs|tsx?)$|^(?:package(?:-lock)?|case-cn)\.json$/.test(entry.name))continue;
        files[rel]=digest(readFileSync(join(root,rel)));
      }
    }
  }
  collect('');
  const sourceSHA256=digest(JSON.stringify(files));
  const dependencyVersions={};
  for (const name of Object.keys(JSON.parse(readFileSync(join(root,'package.json'))).dependencies).sort()){
    const file=join(root,'node_modules',name,'package.json');
    dependencyVersions[name]=existsSync(file)?JSON.parse(readFileSync(file)).version:null;
  }
  return {id:'PD1-'+sourceSHA256.slice(0,12),sourceSHA256,node:process.version,platform:process.platform,arch:process.arch,dependencyVersions,files};
}
if (process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) console.log(JSON.stringify(version(),null,2));
