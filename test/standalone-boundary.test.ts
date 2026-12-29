import test from 'node:test';
import assert from 'node:assert/strict';

test('smoke standalone boundary permits only own settings page and does not inspect tabs',async t=>{
  const old=Object.getOwnPropertyDescriptor(globalThis,'chrome');
  t.after(()=>{if(old)Object.defineProperty(globalThis,'chrome',old);else Reflect.deleteProperty(globalThis,'chrome');});
  let messages=0;
  Object.defineProperty(globalThis,'chrome',{configurable:true,value:{
    storage:{local:{setAccessLevel:async ()=>{}}},
    runtime:{id:'fixture',getURL:(p:string)=>'chrome-extension://fixture/'+p,sendMessage:async()=>{messages++;}},
    get tabs(){throw Error('standalone must not access tabs');}
  }});
  const {isStandaloneOptionsSender,broadcastPublic}=await import('../src/standalone/background-context');
  assert.equal(isStandaloneOptionsSender({id:'fixture',url:'chrome-extension://fixture/options/index.html#notes',frameId:0}),true);
  assert.equal(isStandaloneOptionsSender({id:'fixture',url:'https://school.example/lesson',frameId:0}),false);
  assert.equal(isStandaloneOptionsSender({id:'fixture',url:'chrome-extension://fixture/options/index.html',frameId:1}),false);
  assert.equal(isStandaloneOptionsSender({id:'other',url:'chrome-extension://fixture/options/index.html'}),false);
  await broadcastPublic({type:'fixture:changed'}); assert.equal(messages,1);
});
