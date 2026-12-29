import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { fetchModelDirectory, modelDirectory } from '../src/features/api-settings/model-discovery';
import { mountSavedQuestions } from '../src/features/saved-questions/ui';
import { mountConfigBackup } from '../src/features/config-backup/ui';

test('smoke model discovery stays on the chosen HTTPS origin and returns validated distinct IDs', async () => {
  const url = modelDirectory('https://models.example/v1');
  assert.equal(url.href,'https://models.example/v1/models');
  for (const url of ['http://models.example/v1','https://u:p@models.example/v1','https://models.example/custom','https://models.example/v1?q=1']) assert.throws(() => modelDirectory(url));
  const signal = new AbortController().signal;
  const ids = await fetchModelDirectory(url,'test-value',signal,async (input, init) => {
    assert.equal(input,url.href); assert.equal(init?.method,'GET'); assert.equal(init?.credentials,'omit'); assert.equal(init?.redirect,'error');
    assert.equal(new Headers(init?.headers).get('Authorization'),'Bearer test-value');
    return Response.json({data:[{id:'item/b'},{id:'item-a'},{id:'item-a'},{id:'test-value'},{id:'<b>untrusted</b>'}]});
  });
  assert.deepEqual(ids,['item-a','item/b']);
  await assert.rejects(fetchModelDirectory(url,'dummy',signal,async () => Response.json({ unexpected: [] })),/不支持/);
  await assert.rejects(fetchModelDirectory(url,'dummy',signal,async () => new Response('x'.repeat(1_048_577))),/过大/);
});

test('smoke standalone saved-note drafts survive rerender and do not overwrite an external edit', async t => {
  const dom = new JSDOM('<main></main>',{ url:'https://fixture.example/' });
  t.after(() => dom.window.close());
  const previous = new Map<string,PropertyDescriptor|undefined>();
  function bind(k:string,v:unknown) { previous.set(k,Object.getOwnPropertyDescriptor(globalThis,k)); Object.defineProperty(globalThis,k,{value:v,configurable:true}); }
  t.after(() => { for (const [k,desc] of previous) { if(desc) Object.defineProperty(globalThis,k,desc); else Reflect.deleteProperty(globalThis,k); } });
  bind('window',dom.window); bind('document',dom.window.document);
  let version=1, saves=0; let notify: ((message:{type:string},sender:{id:string})=>void)|undefined;
  const item = () => ({id:'fixture',version,createdAt:'',updatedAt:'',mastered:false,wrong:false,note:'之前的笔记',tags:[],course:'样例',source:'本地',
    question:{stem:'笔记演示',number:'1',options:[]}});
  bind('chrome',{ runtime:{ id:'fixture',onMessage:{addListener:(fn:typeof notify)=>{notify=fn;},removeListener:()=>{}},
    sendMessage:async (m:{type:string})=>{ if(m.type.endsWith(':save')) saves++; return {ok:true,value:[item()]}; } } });
  const doc=dom.window.document, root=doc.querySelector('main')!;
  const dispose=mountSavedQuestions(root); await wait(0);
  const input = root.querySelector('textarea')!; input.value='我未保存的草稿'; input.dispatchEvent(new dom.window.Event('input'));
  notify!({type:'toolbox:saved:changed'},{id:'fixture'}); await wait(0);
  assert.equal(root.querySelector('textarea')!.value,'我未保存的草稿');
  version++; notify!({type:'toolbox:saved:changed'},{id:'fixture'}); await wait(0);
  const save = [...root.querySelectorAll('button')].find(b=>b.textContent==='保存笔记')!;
  assert.equal(save.disabled,true); assert.equal(saves,0); assert.match(root.textContent!,/已在别处更新/); dispose();
});

test('smoke declining plaintext backup does not request or download credentials', async t => {
  const dom = new JSDOM('<main></main>'); const old = new Map<string,PropertyDescriptor|undefined>();
  const set = (k:string,v:unknown) => { old.set(k,Object.getOwnPropertyDescriptor(globalThis,k)); Object.defineProperty(globalThis,k,{value:v,configurable:true}); };
  t.after(()=>{ for (const [k,d] of old) { if(d) Object.defineProperty(globalThis,k,d); else Reflect.deleteProperty(globalThis,k); } dom.window.close(); });
  let requested=0, confirmed=0;
  dom.window.confirm=()=>{ confirmed++; return false; };
  set('window',dom.window); set('AbortController',dom.window.AbortController); set('chrome',{runtime:{sendMessage:()=>{requested++;}}});
  const root=dom.window.document.querySelector('main')!; const dispose=mountConfigBackup(root,()=>{}); t.after(dispose);
  (root.querySelector('.backup-export') as HTMLButtonElement).click(); await wait(0);
  assert.equal(confirmed,1); assert.equal(requested,0);
});
