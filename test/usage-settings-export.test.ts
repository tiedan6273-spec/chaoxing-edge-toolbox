import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { API_SETTINGS_KEY, normalizeApiSettings } from '../src/features/api-settings/types';
import { ACTIVITY_SETTINGS, USAGE_KEY, emptyLedger, type ActivitySettings, type ActivityStatus, type UsageLedger } from '../src/features/activity/types';
import { mountActivitySettings } from '../src/features/activity/ui';
import { inspectQuestionPage, readQuestionControl } from '../src/features/question-answer/adapters/chaoxing';
import { createQuestionResultsFile } from '../src/features/question-answer/export';
import { handleAnswerPageCommand } from '../src/features/question-answer/page';
import type { QuestionAnswerState, QuestionSnapshot } from '../src/features/question-answer/types';

const config = { version: 1 as const, endpoint: 'https://example.org/chat/completions', apiKey: 'fake', model: 'a', stream: true };
async function until(check: () => boolean) { for (let i = 0; i < 300; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); } throw new Error('condition timed out'); }
function browserMock(data: Record<string, unknown>, rpc?: (m: Record<string, unknown>) => Promise<unknown>) {
  const dom = new JSDOM('<div id="root"></div>');
  const previous = new Map(['document', 'chrome', 'CustomEvent'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.window.document });
  Object.defineProperty(globalThis, 'CustomEvent', { configurable: true, value: dom.window.CustomEvent });
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    runtime: { id: 'test', getURL: (p: string) => `chrome-extension://test/${p}`, sendMessage: async (m: Record<string, unknown>) => ({ ok: true, value: await rpc?.(m) }) },
    permissions: { contains: async () => true }, storage: { local: { setAccessLevel: async () => {}, get: async (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, structuredClone(data[k])])), set: async (v: Record<string, unknown>) => { Object.assign(data, structuredClone(v)); } } },
  } });
  return { dom, close() { dom.window.close(); for (const [key, value] of previous) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); } } };
}

test('changing a model price preserves accumulated usage and the original price of in-flight requests', async () => {
  const data: Record<string, unknown> = { [API_SETTINGS_KEY]: normalizeApiSettings(config) }; const h = browserMock(data);
  try {
    const { apiIdentity, beginUsage, finishUsage } = await import('../src/features/activity/usage-background');
    const { activityRoutes } = await import('../src/features/activity/background');
    const identity = await apiIdentity(config);
    data[ACTIVITY_SETTINGS] = { retentionDays: 7, budget: 0, prices: { [identity]: { identity, input: 1, cached: 1, output: 1 } } };
    data[USAGE_KEY] = { ...emptyLedger(), requests: 2, input: 20, cost: 0.3 };
    const ticket = await beginUsage(config);
    await activityRoutes['toolbox:activity:save'].handle({ identity, settings: { retentionDays: 7, budget: 5, pricing: { identity, input: 2, cached: 2, output: 2 } } }, {});
    assert.equal((data[USAGE_KEY] as UsageLedger).requests, 3); assert.equal((data[USAGE_KEY] as UsageLedger).cost, 0.3);
    await finishUsage(ticket, { input: 100000, output: 0, cached: 0, reasoning: 0 });
    assert.equal((data[USAGE_KEY] as UsageLedger).cost, 0.4);
    const next = await beginUsage(config); await finishUsage(next, { input: 100000, output: 0, cached: 0, reasoning: 0 });
    assert.ok(Math.abs((data[USAGE_KEY] as UsageLedger).cost - 0.6) < 1e-10);
  } finally { h.close(); }
});

test('price form accepts input/output prices with cache blank and follows model updates without a stale identity', async () => {
  const data: Record<string, unknown> = {}; const saved: Array<{ identity: string; settings: ActivitySettings }> = [];
  let status: ActivityStatus = { settings: { retentionDays: 7, budget: 0 }, ledger: emptyLedger(), model: 'a', identity: 'a', priced: false, historyCount: 0,
    models: [{ identity: 'a', name: 'A', model: 'a' }] };
  const h = browserMock(data, async message => {
    if (message.type === 'toolbox:activity:status') return structuredClone(status);
    if (message.type === 'toolbox:activity:save') { saved.push(message as unknown as typeof saved[number]); return; }
    throw new Error('unexpected RPC');
  });
  let dispose: (() => void) | undefined;
  try {
    const root = document.getElementById('root')!; dispose = mountActivitySettings(root);
    await until(() => root.querySelector<HTMLSelectElement>('#usage-model')?.value === 'a' && !root.querySelector<HTMLInputElement>('#usage-input')!.disabled);
    const fill = (selector: string, value: string) => { const el = root.querySelector<HTMLInputElement>(selector)!; el.value = value; el.dispatchEvent(new h.dom.window.Event('input', { bubbles: true })); };
    fill('#usage-input', '1.5'); fill('#usage-output', '3');
    root.querySelector('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => saved.length === 1);
    assert.equal(saved[0].settings.pricing?.cached, 1.5);
    await until(() => !root.querySelector<HTMLInputElement>('#usage-input')!.disabled);
    status = { ...status, identity: 'b', model: 'b', models: [{ identity: 'b', name: 'B', model: 'b' }] };
    root.dispatchEvent(new h.dom.window.CustomEvent('api-models-saved'));
    await until(() => root.querySelector<HTMLSelectElement>('#usage-model')?.value === 'b');
    fill('#usage-input', '2'); fill('#usage-cached', '0'); fill('#usage-output', '4');
    root.querySelector('form')!.dispatchEvent(new h.dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await until(() => saved.length === 2);
    assert.equal(saved[1].identity, 'b'); assert.equal(saved[1].settings.pricing?.cached, 0);
  } finally { dispose?.(); h.close(); }
});

for (const type of ['radio', 'checkbox']) test(`Chaoxing native ${type} question without legacy hidden type remains readable and exportable`, async () => {
  const dom = new JSDOM(`<form id="submitForm"><div class="questionLi" data-question-id="native"><h3 class="question-title">1. 数据库选择题</h3>
    <ul class="answerBg"><li><label class="answer_p"><input type="${type}" name="q" value="A">A. MySQL</label></li><li><label class="answer_p"><input type="${type}" name="q" value="B">B. PostgreSQL</label></li></ul></div></form>`, { url: 'https://mooc1.chaoxing.com/exam/test' });
  try {
    const page = inspectQuestionPage(dom.window as unknown as Window); const q = page.entries[0].snapshot;
    assert.equal(q.kind, type === 'radio' ? 'single' : 'multiple'); assert.equal(q.supported, true); assert.equal(q.stem, '数据库选择题');
    const state: QuestionAnswerState = { phase: 'complete', running: false, message: '', rows: [{ id: 'r', phase: 'searched', message: '', text: '', source: 'ai', resultAnswer: { choices: ['option-1'] }, target: { frameId: 0, documentKey: page.snapshot.documentKey, scopeKey: page.snapshot.scopeKey, question: q } }] };
    const file = createQuestionResultsFile(state, 'txt', '导出样本');
    assert.match(file.content, /数据库选择题/); assert.match(file.content, /A · MySQL/); assert.doesNotMatch(file.content, /未识别题型/);
    const result = await handleAnswerPageCommand(dom.window as unknown as Window, { action: 'write', documentKey: page.snapshot.documentKey,
      scopeKey: page.snapshot.scopeKey, key: q.key, fingerprint: q.fingerprint, expectedVersion: readQuestionControl(dom.window as unknown as Window, page.entries[0]).version,
      answer: { choices: ['option-1'] }, replace: false });
    assert.equal(result.ok, true); assert.equal(dom.window.document.querySelector<HTMLInputElement>('input[value=A]')!.checked, true);
  } finally { dom.window.close(); }
});

test('native text questions are exported with captured text answers while complex or nameless radio groups stay unsupported', () => {
  const dom = new JSDOM('<div class="questionLi" data-question-id="text"><h3 class="questionTitle">说明事务</h3><div class="textDIV"><textarea>事务是一组操作。</textarea></div></div>', { url: 'https://mooc1.chaoxing.com/exam/test' });
  try {
    const entry = inspectQuestionPage(dom.window as unknown as Window).entries[0]; assert.equal(entry.snapshot.kind, 'completion');
    assert.deepEqual(readQuestionControl(dom.window as unknown as Window, entry).answer, { texts: ['事务是一组操作。'] });
    dom.window.document.querySelector('.textDIV')!.outerHTML = '<ul class="answerBg"><li><label class="answer_p"><input type="radio">A.甲</label></li><li><label class="answer_p"><input type="radio">B.乙</label></li></ul>';
    assert.equal(inspectQuestionPage(dom.window as unknown as Window).entries[0].snapshot.supported, false);
  } finally { dom.window.close(); }
});

test('read-only TXT preserves captured question content when structured stem is unavailable', () => {
  const q: QuestionSnapshot = { key: 'q', fingerprint: 'fp', number: '1', kind: 'unsupported', stem: '', markdown: '这是一道保留了原页文本的题目\nA. 甲\nB. 乙', supported: false, reason: '控件未适配', options: [], fields: [], children: [], images: [] };
  const state: QuestionAnswerState = { phase: 'complete', running: false, message: '', rows: [{ id: 'r', phase: 'unsupported', message: '控件未适配', text: 'AI参考答案：甲', source: 'ai', target: { frameId: 0, documentKey: 'doc', scopeKey: 'scope', question: q } }] };
  const text = createQuestionResultsFile(state, 'txt', '回归').content;
  assert.match(text, /这是一道保留了原页文本的题目/); assert.match(text, /AI参考答案：甲/);
  assert.match(text, /控件未适配/); assert.equal(q.stem, '');
});

test('conflicting or composite Chaoxing controls never infer an answerable simple type', () => {
  const dom = new JSDOM('<div class="questionLi" data-question-id="q"><h3 class="mark_name">测试</h3><input name="type1" value="0"><input name="type2" value="1"><ul class="answerBg"><li><label class="answer_p"><input type="radio">A.甲</label></li><li><label class="answer_p"><input type="radio">B.乙</label></li></ul></div>', { url: 'https://mooc1.chaoxing.com/exam/test' });
  try { const page = inspectQuestionPage(dom.window as unknown as Window); assert.equal(page.entries[0].snapshot.supported, false); assert.equal(readQuestionControl(dom.window as unknown as Window, page.entries[0]).ready, false); }
  finally { dom.window.close(); }
});
