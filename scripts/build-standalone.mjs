import { build } from 'esbuild';
import { mkdir, mkdtemp, cp, readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { zipSync, strToU8 } from 'fflate';
import { stageDocuments } from './stage-documents.mjs';
import { verifyRelease } from './verify-release.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const args=process.argv.slice(2);
if (args.some(arg=>arg!=='--formal') || args.length>1) throw Error('用法：node scripts/build.mjs [--formal]');
const formal=args[0]==='--formal';
const {version}=JSON.parse(await readFile(join(root,'package.json'),'utf8'));
const lock=JSON.parse(await readFile(join(root,'package-lock.json'),'utf8'));
if (lock.version!==version || lock.packages?.['']?.version!==version) throw Error('lockfile 版本不同步');
const git=(...argv)=>execFileSync('git',argv,{cwd:root,encoding:'utf8'}).trim();
const commit=git('rev-parse','HEAD');
const dirty=Boolean(git('status','--short'));
if(formal){
  if(dirty) throw Error('正式构建需要干净工作树');
  if(git('rev-parse','--verify','refs/tags/v'+version+'^{commit}')!==commit)throw Error('正式版标签与 HEAD 不一致');
  if(process.env.GITHUB_REF_TYPE==='tag' && process.env.GITHUB_REF_NAME!=='v'+version)throw Error('CI 标签与版本不一致');
} else if(process.env.GITHUB_REF_TYPE==='tag') throw Error('标签必须使用 --formal');
const source=formal?'github-release':process.env.GITHUB_ACTIONS==='true'?'github-actions':'local';
const base=join(root,'release','local'); await mkdir(base,{recursive:true});
const stage=await mkdtemp(join(base,formal?'release-':'candidate-')); const out=join(stage,'unpacked'); await mkdir(out);
const get=path=>join(root,path);
const copy=async (from,to)=>{ await mkdir(resolve(out,to,'..'),{recursive:true}); await cp(get(from),join(out,to),{recursive:true}); };
const write=async (name,data)=>{await mkdir(resolve(out,name,'..'),{recursive:true}); await writeFile(join(out,name),data);};
// Reuse pure local utility modules, but never the historic tab-broadcast implementation.
const localContext={name:'standalone-local-context',setup(build){
  build.onResolve({filter:/\/core\/background-context$/},()=>({path:join(root,'src','standalone','background-context.ts')}));
}};
const safeMixed=new Set(['src/core/extension-rpc.ts','src/shared/sites.ts',
  'src/features/answer-exchange/protocol.ts','src/features/answer-exchange/types.ts',
  'src/features/answer-pacing/background.ts','src/features/answer-pacing/scheduler.ts','src/features/answer-pacing/types.ts',
  ...['answer-format','export-ui','export','normalize','protocol','review','types'].map(n=>'src/features/question-answer/'+n+'.ts')]);
const sources=new Set();
function verifyInputs(meta){
  for(const raw of Object.keys(meta.inputs)){
    const path=raw.replaceAll('\\','/');
    if(path.startsWith('node_modules/'))continue;
    if(!safeMixed.has(path) && !/^src\/(?:standalone|features\/(?:activity|api-settings|config-backup|local-question-bank|question-bank|saved-questions|update-check))\/[a-z0-9-]+\.ts$/.test(path))throw Error('独立学习版引入了未核验模块：'+path);
    sources.add(path);
  }
}
const pageBundles=await build({entryPoints:{'background/index':'src/standalone/background.ts','popup/index':'src/standalone/popup.ts','options/index':'src/standalone/options.ts'},
  absWorkingDir:root,outdir:out,bundle:true,format:'iife',target:'chrome119',charset:'utf8',metafile:true,legalComments:'none',sourcemap:false,
  loader:{'.css':'text'},plugins:[localContext]});
verifyInputs(pageBundles.metafile);
await copy('src/standalone/popup.html','popup/index.html');await copy('src/standalone/popup.css','popup/style.css');await copy('src/standalone/options.html','options/index.html');await copy('src/options/style.css','options/style.css');
await copy('src/core/design-tokens.css','core/design-tokens.css');await copy('src/core/usage-ring.css','core/usage-ring.css');
await copy('public/icons','icons');
for(const f of ['LICENSE','NOTICE','README.md']) await copy(f,f);
await copy('node_modules/fflate/LICENSE','third-party/fflate-LICENSE');
await stageDocuments(root,out,verifyInputs);
const icon=Object.fromEntries([16,32,48,128].map(n=>[n,'icons/icon'+n+'.png']));
const manifest={manifest_version:3,version,version_name:version+(formal?' 独立学习版':' 本地学习测试包'),name:'学习工具箱 · 独立学习版',
  description:'独立资料整理、离线 OCR、个人收藏笔记与模型设置；不读取或操作学习平台页面。',minimum_chrome_version:'119',
  permissions:['storage','clipboardWrite'],host_permissions:['https://api.github.com/*'],optional_host_permissions:['https://*/*'],
  background:{service_worker:'background/index.js'},options_ui:{page:'options/index.html',open_in_tab:true},action:{default_title:'本地学习资料',default_popup:'popup/index.html',default_icon:icon},icons:icon,
  content_security_policy:{extension_pages:"script-src 'self' 'wasm-unsafe-eval'; object-src 'none'; base-uri 'none'"}};
await write('manifest.json',JSON.stringify(manifest,null,2)+'\n');
await write('build-info.json',JSON.stringify({version,source,commit,dirty,profile:'standalone'},null,2)+'\n');
await write('安装说明.txt',strToU8([
  '学习工具箱 · 独立学习版 '+version+(formal?'（正式版）':'（测试包）'),
  '解压到新的固定目录，打开 edge://extensions 开发人员模式，加载包含 manifest.json 的目录。',
  '从 0.4.x 首次迁移不要覆盖原扩展目录或卸载原版；你可以在原版导出自己的题库与收藏，再在本版手动导入。',
  '这是独立扩展页面，不提供网页面板、自动任务、改写页面或自动答题。之后独立学习版升级按 README 操作。',
  '许可、署名及其他说明见 README.md、LICENSE 与 NOTICE。',
].join('\r\n')));
const entries={};
async function walk(dir){for(const it of await readdir(dir,{withFileTypes:true})){const p=join(dir,it.name);if(it.isDirectory())await walk(p);else if(it.isFile())entries[relative(out,p).replaceAll('\\','/')]=new Uint8Array(await readFile(p));else throw Error('非普通文件');}}
await walk(out); const bytes=zipSync(entries,{level:6}); const filename='chaoxing-edge-toolbox-'+version+'.zip';
const stats=verifyRelease(bytes,{filename,version,commit,formal});
const asset=join(stage,filename), verification=join(stage,'verification.json');
await writeFile(asset,bytes);await writeFile(verification,JSON.stringify({...stats,source,dirty,profile:'standalone',checkedInputs:[...sources].sort()},null,2));
console.log(JSON.stringify({stage,asset,verification,...stats},null,2));
