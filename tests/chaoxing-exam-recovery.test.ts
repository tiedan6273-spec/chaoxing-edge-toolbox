import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { assessmentSceneFromUrl } from '../src/platform/assessment-routes';
import { readPageContext } from '../src/platform/page-context';
import { getDocumentPlatform } from '../src/shared/sites';
import { defaultSettings } from '../src/shared/settings';
import { createQuestionAnswerClient } from '../src/features/question-answer/client';
import { createQuestionAnswerController } from '../src/features/question-answer/controller';
import { inspectQuestionPage, readQuestionControl } from '../src/features/question-answer/adapters/chaoxing';
import { observeQuestionStructure } from '../src/features/question-answer/structure';
import { parseBridgeData, bridgeMessage, type PageBridge } from '../src/shared/bridge';

// Sanitized reconstruction of the captured exam-ans template. No account or exam data.
const paper = `<form id="submitTest" action="/exam-ans/exam/test/reVersionSubmitTestNew"><input name="type" value="0"></form>
  <div id="fanyaMarking" class="FullfanyaMarking TiMu"><div class="mark_info">题量：2</div><h2 class="type_tit">单选题（共2题）</h2>
  ${[1, 2].map(id => `<div class="questionLi singleQuesId" id="sigleQuestionDiv_${id}" data="${id}">
    <h3 class="mark_name colorDeep">${id}. <span class="colorShallow">（单选题）</span>本地结构样本${id}</h3>
    <form><input type="hidden" name="type${id}" value="0"><input type="hidden" name="typeName${id}" value="单选题"><input type="hidden" name="questionId" value="${id}">
      <div class="answerBg"><div class="answer_p">A. 甲</div></div><div class="answerBg"><div class="answer_p">B. 乙</div></div>
      <input type="hidden" name="answer${id}" value="B"></form></div>`).join('')}</div>`;

// Observed homework census: questionIds is empty; totalQuestionNum is opaque, not a numeric count.
const homework = () => `<form id="submitForm" action="/mooc-ans/work/addStudentWorkNewWeb"><input id="questionIds" name="questionIds" type="hidden" value="">
  <div id="fanyaMarking" class="fanyaMarking TiMu"><div class="fanyaMarking_left"><h2 class="mark_title">脱敏作业结构</h2><div class="mark_table">
  <h2 class="type_tit">一. 单选题（共19题，100分）</h2><div class="whiteDiv">${Array.from({length:19},(_,i)=>{
    const id=String(i+1);return `<div class="questionLi singleQuesId" id="question${id}" data="${id}"><h3 class="mark_name">${id}. （单选题）脱敏题干${id}</h3>
      <input type="hidden" id="answertype${id}" name="type${id}" value="0"><input type="hidden" name="questionId" value="${id}">
      <div class="answerBg"><div class="answer_p">A. 甲</div></div><div class="answerBg check_answer"><div class="answer_p">B. 乙</div></div></div>`;
  }).join('')}</div><input id="totalQuestionNum" type="hidden" value="opaque-count-declaration"></div></div>
  <div class="fanyaMarking_right"><div class="topicNumber"><ul class="topicNumber_list clearfix">${Array.from({length:19},(_,i)=>`<li id="answerSheet${i+1}" data="${i+1}" class="active">${i+1}</li>`).join('')}</ul></div></div></div>
  <button type="button" id="save">暂时保存</button><button type="button" id="submit">提交</button></form>`;

test('homework full-paper recognition uses matching type groups, stable questions and answer-sheet identities', () => {
  for(const suffix of ['', '?knowledgeid=legacy&jobid=legacy']){
  const dom=new JSDOM(homework(),{url:`https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew${suffix}`});
  try {
    assert.equal(readPageContext(dom.window.document),'homework');
    const page=inspectQuestionPage(dom.window as unknown as Window);
    assert.equal(page.snapshot.scene,'homework');assert.equal(page.entries.length,19);
    assert.equal(page.snapshot.allLoaded,true);
    assert.ok(page.entries.every(e=>e.snapshot.supported&&readQuestionControl(dom.window as unknown as Window,e).complete));
    assert.equal(page.snapshot.canSave,false);assert.equal(page.snapshot.canSubmit,false);
  }finally{dom.window.close();}
  }
});

test('partial, hidden, duplicate or conflicting paper declarations never enable full-paper review', () => {
  const variants=[
    (doc:Document)=>doc.querySelector('.questionLi')!.remove(),
    (doc:Document)=>doc.querySelector('.questionLi')!.setAttribute('hidden',''),
    (doc:Document)=>doc.querySelector('#answerSheet1')!.remove(),
    (doc:Document)=>doc.querySelector('#answerSheet1')!.setAttribute('data','99'),
    (doc:Document)=>doc.querySelector('#answerSheet2')!.setAttribute('id','answerSheet1'),
    (doc:Document)=>{doc.querySelector('.type_tit')!.textContent='单选题（共20题）';},
    (doc:Document)=>{doc.querySelector<HTMLInputElement>('#questionIds')!.value='1,2';},
    (doc:Document)=>doc.querySelector('#answerSheet1')!.setAttribute('hidden',''),
    (doc:Document)=>doc.querySelector('.questionLi')!.setAttribute('data','wrong'),
    (doc:Document)=>doc.body.insertAdjacentHTML('beforeend','<a rel="next">下一页</a>'),
    (doc:Document)=>doc.querySelector('.type_tit')!.insertAdjacentHTML('beforebegin','<div class="mark_info">题量：20</div>'),
  ];
  for(const mutate of variants){
    const dom=new JSDOM(homework(),{url:'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWorkNew'});
    try {mutate(dom.window.document);assert.equal(inspectQuestionPage(dom.window as unknown as Window).snapshot.allLoaded,false);}
    finally{dom.window.close();}
  }
});

test('exam-ans route and submitTest fallback recognize individual questions inside outer TiMu', () => {
  for (const address of ['https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew?knowledgeid=legacy', 'https://mooc1.chaoxing.com/paper/view']) {
    const dom = new JSDOM(paper, { url: address });
    try {
      assert.equal(readPageContext(dom.window.document), 'exam');
      const page = inspectQuestionPage(dom.window as unknown as Window);
      assert.equal(page.snapshot.scene, 'exam');
      assert.equal(page.entries.length, 2);
      assert.ok(page.entries.every(e => e.snapshot.supported));
      assert.equal(page.snapshot.canSave, false);
      assert.equal(page.snapshot.canSubmit, false);
      const previous = page.snapshot.scopeKey;
      dom.window.document.querySelector('form')!.action = '/exam-ans/exam/test/another';
      assert.notEqual(inspectQuestionPage(dom.window as unknown as Window).snapshot.scopeKey, previous);
    } finally { dom.window.close(); }
  }
  assert.equal(assessmentSceneFromUrl('https://mooc1.chaoxing.com/exam-ans/exam/test'), 'exam');
  assert.equal(assessmentSceneFromUrl('https://example.org/exam-ans/exam/test'), undefined);
});

test('UEditor frames do not inherit an exam scene or open answer clients', () => {
  const dom = new JSDOM('<iframe id="ueditor_0"></iframe><iframe id="paper"></iframe>', { url: 'https://mooc1.chaoxing.com/exam/test' });
  try {
    const editor = dom.window.document.querySelector<HTMLIFrameElement>('#ueditor_0')!.contentWindow!;
    const ordinary = dom.window.document.querySelector<HTMLIFrameElement>('#paper')!.contentWindow!;
    assert.equal(getDocumentPlatform(editor as unknown as Window), undefined);
    assert.equal(inspectQuestionPage(editor as unknown as Window).snapshot.scene, 'unsupported');
    assert.equal(getDocumentPlatform(ordinary as unknown as Window)?.id, 'chaoxing');
  } finally { dom.window.close(); }
});

test('answer bridge reports invalid page payloads instead of silently dropping a known reply', () => {
  const parsed = parseBridgeData({ channel: 'chaoxing-toolbox:page:v1', kind: 'answer-result', requestId: 'request-1', result: { ok: true, snapshot: { scene: 'exam' } } });
  assert.equal(parsed?.kind, 'answer-result');
  if (parsed?.kind !== 'answer-result') throw new Error('missing reply');
  assert.equal(parsed.result.ok, false);
  assert.match(parsed.result.error!, /页面.*格式|页面.*数据/);
});

test('structure observer ignores editor reloads and watches submitTest identity changes', async () => {
  const dom = new JSDOM(paper + '<iframe id="ueditor_0"></iframe><iframe id="widget" src="/widgets/clock"></iframe>', { url: 'https://mooc1.chaoxing.com/exam-ans/exam/test' });
  let changes = 0;
  const stop = observeQuestionStructure(dom.window.document, () => changes++);
  try {
    dom.window.document.querySelector('iframe')!.dispatchEvent(new dom.window.Event('load'));
    dom.window.document.querySelector('#widget')!.dispatchEvent(new dom.window.Event('load'));
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(changes, 0);
    dom.window.document.querySelector('form')!.action = '/exam-ans/exam/test/another';
    await new Promise(resolve => setTimeout(resolve, 60));
    assert.equal(changes, 1);
  } finally { stop(); dom.window.close(); }
});

test('invalid data remains bounded and does not cause an automatic request loop', async () => {
  const h = clientHarness((port,message)=>{ if(message.operation==='scan') queueMicrotask(()=>port.onMessage.emit({kind:'response',id:message.id,result:[{frameId:0,snapshot:{scene:'exam'}}]})); });
  try {
    await assert.rejects(h.client.runtime.scan(new AbortController().signal), /数据格式异常/);
    assert.equal(h.ports[0].messages.filter(m=>m.operation==='scan').length,1);
  } finally { h.close(); }
});

test('a scan retry stops immediately when the user pauses', async () => {
  const h = clientHarness((port,message)=>{ if(message.operation==='scan') queueMicrotask(()=>port.disconnect()); });
  const abort = new AbortController();
  try {
    const promise = h.client.runtime.scan(abort.signal);
    setTimeout(()=>abort.abort(),20);
    await assert.rejects(promise, /暂停/);
    assert.equal(h.ports.flatMap(p=>p.messages).filter(m=>m.operation==='scan').length,1);
  } finally { h.close(); }
});

class FakeEvent<T> {
  listeners: Array<(value: T) => void> = [];
  addListener(listener: (value: T) => void) { this.listeners.push(listener); }
  emit(value: T) { for (const listener of this.listeners) listener(value); }
}
class FakePort {
  onMessage = new FakeEvent<Record<string, unknown>>();
  onDisconnect = new FakeEvent<void>();
  messages: Record<string, unknown>[] = [];
  closed = false;
  constructor(private sent: (port: FakePort, message: Record<string, unknown>) => void) {}
  postMessage(message: Record<string, unknown>) {
    if (this.closed) throw new Error('Attempting to use a disconnected port object');
    this.messages.push(message); this.sent(this, message);
  }
  disconnect() { if (!this.closed) { this.closed = true; this.onDisconnect.emit(); } }
}
function clientHarness(sent: (port: FakePort, message: Record<string, unknown>, index: number) => void, bridge?: PageBridge) {
  const ports: FakePort[] = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: {
    id: 'local-test', connect() { const port = new FakePort((p,m) => sent(p,m,ports.indexOf(p))); ports.push(port); return port; },
  } } });
  const settings = defaultSettings(); settings.enabled = true; settings.features['question-answer'] = true;
  const client = createQuestionAnswerClient(bridge ?? { send() {}, dispose() {} }, () => settings);
  return { client, ports, close() { client.dispose(); if (previous) Object.defineProperty(globalThis, 'chrome', previous); else Reflect.deleteProperty(globalThis, 'chrome'); } };
}

test('a transient disconnect during scanning reconnects once and permits later scans', async () => {
  const h = clientHarness((port, message, index) => {
    if (message.operation !== 'scan') return;
    queueMicrotask(() => index === 0 ? port.disconnect() : port.onMessage.emit({ kind: 'response', id: message.id, result: [] }));
  });
  try {
    assert.deepEqual(await h.client.runtime.scan(new AbortController().signal), []);
    assert.deepEqual(await h.client.runtime.scan(new AbortController().signal), []);
    assert.equal(h.ports.length, 2);
    assert.equal(h.ports.flatMap(p=>p.messages).filter(m=>m.operation === 'scan').length, 3);
  } finally { h.close(); }
});

test('write operations are never replayed after losing the connection', async () => {
  const h = clientHarness((port,message) => { if (message.operation === 'page') queueMicrotask(()=>port.disconnect()); });
  try {
    await assert.rejects(h.client.runtime.page({frameId:0}, { action:'write', documentKey:'d', scopeKey:'s', key:'q', fingerprint:'f', expectedVersion:'v', replace:false, answer:{choices:['option-1']} }, new AbortController().signal), /断开|中断/);
    assert.equal(h.ports.flatMap(p=>p.messages).filter(m=>m.operation === 'page').length, 1);
  } finally { h.close(); }
});

test('synchronous page bridge failures are returned to the broker immediately', () => {
  const h = clientHarness(()=>{}, { send(message) { if (message.kind === 'answer-command' && message.command.action === 'inspect') throw new Error('closed'); }, dispose() {} });
  try {
    h.ports[0].onMessage.emit({kind:'page-request',id:'read-1',command:{action:'inspect'}});
    const reply = h.ports[0].messages.find(m=>m.kind === 'page-result');
    assert.deepEqual(reply?.result, {ok:false,error:'题目页面连接异常，请点击“识别当前页”重试；若扩展刚更新，请在平台保存答案后刷新页面。'});
    h.client.receive(bridgeMessage({kind:'answer-result', requestId:'read-1',result:{ok:true}}));
    assert.equal(h.ports[0].messages.filter(m=>m.kind==='page-result').length,1);
  } finally { h.close(); }
});

test('failed re-identification is visible, retains old answers, and recovers after an explicit retry', async () => {
  const dom = new JSDOM(paper, {url:'https://mooc1.chaoxing.com/exam-ans/exam/test'});
  const snapshot = inspectQuestionPage(dom.window as unknown as Window).snapshot;
  let fail = false; let generations = 0; let writes = 0;
  const controller = createQuestionAnswerController({
    isEnabled:()=>true,
    getSources:async()=>({selection:'ai',bank:{configured:false,authorized:false},ai:{enabled:true,configured:true,authorized:true,supportsImages:true}}),
    saveSource:async()=>{}, generate:async()=>{generations++;throw new Error('unexpected');},
    runtime:{
      scan:async()=>{if(fail)throw new Error('答题连接已断开，请重新识别当前页。');return [{frameId:0,snapshot}];},
      page:async(_,command)=>{if(command.action!=='read')writes++;return {ok:true,control:{ready:true,hasContent:true,complete:true,version:'existing',answer:{choices:['option-2']}}};},
      cancel(){},
    },
  });
  const preview = async()=>{
    controller.preview!();
    for(let i=0;i<100&&controller.getState().previewing;i++)await new Promise(resolve=>setTimeout(resolve,2));
    assert.equal(controller.getState().previewing,false);
  };
  try {
    await preview();
    const before=controller.getState().rows.map(row=>row.currentAnswer);
    fail=true;await preview();
    assert.equal(controller.getState().phase,'error');assert.equal(controller.getState().previewStale,true);
    assert.match(controller.getState().message,/连接已断开/);
    assert.deepEqual(controller.getState().rows.map(row=>row.currentAnswer),before);
    fail=false;await preview();
    assert.equal(controller.getState().phase,'idle');assert.equal(controller.getState().previewStale,false);
    assert.ok(controller.getState().rows.every(row=>!row.readOnly));
    assert.deepEqual(controller.getState().rows.map(row=>row.currentAnswer),before);
    assert.equal(generations,0);assert.equal(writes,0);
  } finally {controller.dispose();dom.window.close();}
});
