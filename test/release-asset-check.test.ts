import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
// @ts-expect-error Standalone, Node-only release gate has no browser declaration.
import { verifyRelease } from '../scripts/verify-release.mjs';

test('smoke release asset checks actual ZIP, references, origin policy, version and provenance', () => {
  const version='1.2.3',commit='a'.repeat(40), filename='chaoxing-edge-toolbox-1.2.3.zip';
  const manifest={manifest_version:3,version,permissions:['storage','clipboardWrite'],host_permissions:['https://api.github.com/*'],optional_host_permissions:['https://*/*'],
    action:{default_popup:'popup/index.html'},options_ui:{page:'options/index.html',open_in_tab:true},background:{service_worker:'background/index.js'}};
  const rows:Record<string,string>={'manifest.json':JSON.stringify(manifest),'build-info.json':JSON.stringify({version,commit,source:'github-release',profile:'standalone',dirty:false}),
    'popup/index.html':'<script src="main.js"></script>','popup/main.js':'void 0','popup/index.js':'void 0','options/index.html':'<main></main>','options/index.js':'void 0','background/index.js':'void 0',
    'README.md':'fixture','NOTICE':'chenni0828','LICENSE':'GNU GENERAL PUBLIC LICENSE','third-party/fflate-LICENSE':'fixture','安装说明.txt':'fixture'};
  const run = (files:Record<string,string>) => verifyRelease(zipSync(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strToU8(v)]))),{filename,version,commit});
  assert.match(run(rows).sha256,/^[0-9a-f]{64}$/);
  const missing={...rows}; delete missing['popup/main.js']; assert.throws(()=>run(missing),/资源未打包/);
  assert.throws(()=>run({...rows,'manifest.json':JSON.stringify({...manifest,content_scripts:[{js:['x.js']}]})}),/注入/);
  assert.throws(()=>run({...rows,'standalone/Cookies.db':'fixture'}),/私密/);
  assert.throws(()=>run({...rows,'manifest.json':JSON.stringify({...manifest,permissions:['storage','clipboardWrite','tabs']})}),/权限/);
  assert.throws(()=>run({...rows,'manifest.json':JSON.stringify({...manifest,host_permissions:['https://school.example/*']})}),/主机/);
  assert.throws(()=>run({...rows,'background/index.js':'chrome.tabs.query({});'}),/网页控制/);
  assert.throws(()=>run({...rows,'build-info.json':JSON.stringify({version,commit,source:'local',profile:'standalone',dirty:false})}),/正式版/);
});
