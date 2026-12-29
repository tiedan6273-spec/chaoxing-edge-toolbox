import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { basename, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipSync } from 'fflate';

function requireThat(ok, problem) { if (!ok) throw new Error(problem); }
const MAX = 192 * 1024 * 1024, text = new TextDecoder();
const rel = path => typeof path === 'string' && path.length > 0 && path.length < 360
  && !/[\\:\0]/.test(path) && !path.startsWith('/') && path.split('/').every(p => p && p !== '.' && p !== '..');

export function verifyRelease(bytes,{filename,version,commit,formal=true}) {
  requireThat(/^\d+\.\d+\.\d+$/.test(version) && /^[a-f0-9]{40}$/.test(commit),'缺少明确的版本或完整 Git 提交');
  requireThat(filename === 'chaoxing-edge-toolbox-' + version + '.zip','安装包名与版本不匹配');
  requireThat(bytes.byteLength > 0 && bytes.byteLength <= MAX,'ZIP 压缩体积异常');
  const seen = new Set(); let expanded = 0;
  const files=unzipSync(bytes,{filter: item => {
    const n=item.name;
    requireThat(rel(n) && !seen.has(n) && seen.size < 2500,'条目路径、数量或重名异常');
    seen.add(n); expanded += item.originalSize; requireThat(expanded <= MAX && item.originalSize <= 72*1024*1024,'解压体积超限');
    const rootFile = ['manifest.json','build-info.json','README.md','LICENSE','NOTICE','安装说明.txt'].includes(n);
    requireThat(rootFile || /^(icons|core|vendor|local-bank|third-party|options|popup|background|standalone)\//.test(n),'发现非分发目录或未知根文件：'+n);
    requireThat(!/(?:^|\/)(?:\.git|\.env(?:\.|$)|node_modules|cookies?|secrets?|credentials?|profiles?|user data|local state|login data)(?:[./]|$)|\.(?:pem|key|pfx|sqlite|db|map|log|crx)$/i.test(n),'包内发现私密或开发文件类别');
    return true;
  }});
  const has = name => Object.hasOwn(files,name);
  for(const f of ['manifest.json','build-info.json','README.md','LICENSE','NOTICE','安装说明.txt','third-party/fflate-LICENSE']) requireThat(has(f),'缺失 '+f);
  const m=JSON.parse(text.decode(files['manifest.json'])), info=JSON.parse(text.decode(files['build-info.json']));
  requireThat(m.manifest_version===3 && m.version===version && info.version===version && info.commit===commit,'manifest 或构建元数据与版本/提交不符');
  requireThat(info.profile==='standalone','分发配置不是独立学习版');
  if(formal) requireThat(info.source==='github-release' && info.dirty===false,'不是已提交的正式版构建');
  const manifestKeys=new Set(['manifest_version','version','version_name','name','description','minimum_chrome_version','permissions','host_permissions','optional_host_permissions','background','options_ui','action','icons','content_security_policy']);
  requireThat(Object.keys(m).every(k=>manifestKeys.has(k)),'独立学习包不得向平台注入脚本、公开运行入口或声明非分发配置');
  const same=(actual,expected)=>Array.isArray(actual)&&actual.length===expected.length&&expected.every(p=>actual.includes(p));
  requireThat(same(m.permissions,['storage','clipboardWrite']),'独立版浏览器权限不匹配');
  requireThat(same(m.host_permissions,['https://api.github.com/*']),'出现非更新检查的强制主机权限');
  requireThat(same(m.optional_host_permissions,['https://*/*']),'可选服务商权限不符合 HTTPS 范围');
  requireThat(Object.keys(m.background??{}).length===1 && m.background?.service_worker==='background/index.js','独立后台入口错误');
  requireThat(m.options_ui?.page==='options/index.html' && m.options_ui?.open_in_tab===true && m.action?.default_popup==='popup/index.html','独立 UI 入口错误');
  const refs=[m.background?.service_worker,m.action?.default_popup,m.options_ui?.page,...Object.values(m.icons??{}),...Object.values(m.action?.default_icon??{})];
  for(const path of refs) requireThat(rel(path) && has(path),'manifest 引用缺失或异常：'+path);
  for(const script of ['background/index.js','options/index.js','popup/index.js']) {
    requireThat(has(script),'缺失独立 JS 入口：'+script);
    requireThat(!/\bchrome\s*\.\s*(?:tabs|scripting|webRequest|cookies|offscreen)\b|\bonMessageExternal\b|\bexecuteScript\b/.test(text.decode(files[script])),'独立入口含有网页控制、额外数据访问或外部消息 API：'+script);
  }
  for(const doc of [m.action.default_popup,m.options_ui.page]){
    const html=text.decode(files[doc]); for(const match of html.matchAll(/<(?:script|link|img)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/gi)) {
      const path=posix.normalize(posix.join(posix.dirname(doc),match[1]));
      requireThat(rel(path) && has(path),'界面资源未打包：'+path);
    }
  }
  requireThat(/GNU GENERAL PUBLIC LICENSE/.test(text.decode(files.LICENSE)) && /chenni0828/.test(text.decode(files.NOTICE)),'缺少 GPL 或原作者署名');
  return {version,commit,files:seen.size,size:bytes.byteLength,sha256:createHash('sha256').update(bytes).digest('hex')};
}
if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const [zip,version,commit,mode]=process.argv.slice(2);
  requireThat(zip && (!mode || mode==='--candidate'),'用法：node scripts/verify-release.mjs ZIP 版本 完整提交 [--candidate]');
  console.log(JSON.stringify(verifyRelease(await readFile(zip),{filename:basename(zip),version,commit,formal:mode!=='--candidate'}),null,2));
}
