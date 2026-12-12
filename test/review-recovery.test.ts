import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createQuestionAnswerController } from '../src/features/question-answer/controller';
import { canPreviewQuestions, canUseQuestionAnswerOperation } from '../src/features/question-answer/permissions';
import { createPageToolsView } from '../src/features/page-tools/ui';
import { getWorkspaces, resolveSceneWorkspace } from '../src/features/workspace-registry';
import { defaultSettings } from '../src/shared/settings';
import { handleAnswerPageCommand } from '../src/features/question-answer/page';
import { inspectZjoocQuestionPage } from '../src/features/question-answer/adapters/zjooc';
import { readQuestionControl } from '../src/features/question-answer/adapters/chaoxing';
import { zjoocExamFixture } from './fixtures/zjooc-exam';
import type { AnswerRuntime } from '../src/features/question-answer/client';
import { parseQuestionReview, type QuestionReviewRequest, type QuestionReviewResult } from '../src/features/question-answer/review';
import { describeToolboxTask } from '../src/features/floating-toolbox/task-status';
import { createQuestionResultsFile } from '../src/features/question-answer/export';
import { pageDiagnosticText } from '../src/features/question-answer/page-diagnostics';
import type { AnswerFrameSnapshot } from '../src/features/question-answer/background';
import type { AnswerControlSnapshot, AnswerSourcesStatus, QuestionSnapshot } from '../src/features/question-answer/types';
import type { PageContext } from '../src/platform/page-context';

const question = (number = 1): QuestionSnapshot => ({ key: `q${number}`, fingerprint: `fp${number}`, number: String(number), kind: 'single', stem: `题目${number}`,
  options: [{ id: 'a', label: 'A', text: '甲' }, { id: 'b', label: 'B', text: '乙' }], fields: [], children: [], images: [], supported: true });
const control = (): AnswerControlSnapshot => ({ ready: false, readable: true, version: 'v1', hasContent: true, complete: true, answer: { choices: ['b'] } });
const sources: AnswerSourcesStatus = { selection: null, bank: { configured: false, authorized: false }, ai: { enabled: true, configured: true, authorized: true, supportsImages: false } };
async function until(check: () => boolean) { for (let i = 0; i < 1000; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 2)); } throw new Error('timed out'); }
function harness(review?: (request: QuestionReviewRequest, signal: AbortSignal) => Promise<QuestionReviewResult>) {
  const frame: AnswerFrameSnapshot = { frameId: 0, snapshot: { documentKey: 'doc', scopeKey: 'paper', scene: 'exam', questions: [question()], complete: true, allLoaded: false, canSave: false, canSubmit: false } };
  const controls = new Map<string, AnswerControlSnapshot>([['q1', control()]]);
  const calls = { scans: 0, requests: [] as QuestionReviewRequest[], writes: 0 };
  let loaded = true; let invalidation: (() => void) | undefined;
  let beforeScan = () => {};
  const status = structuredClone(sources);
  const runtime: AnswerRuntime = {
    scan: async () => { calls.scans++; beforeScan(); return loaded ? [structuredClone(frame)] : []; },
    page: async (target, command) => { if (command.action !== 'read') calls.writes++; return { ok: true, control: structuredClone(controls.get(target.question.key)!) }; },
    cancel() {}, subscribeInvalidation(fn) { invalidation = fn; return () => {}; },
  };
  const controller = createQuestionAnswerController({ runtime, isEnabled: () => false, canReview: () => true, canPreview: () => true,
    reviewScanAttempts: 6, reviewScanDelayMs: 1, getSources: async () => structuredClone(status), saveSource: async () => {},
    generate: async () => { throw new Error('unexpected generation'); },
    review: async (request, signal) => {
      calls.requests.push(structuredClone(request));
      return review ? review(request, signal) : { batchId: request.batchId, items: request.items.map(item => ({ questionId: item.questionId, status: 'suspect', suggestedAnswer: { choices: ['a'] }, reason: '建议核对甲' })) };
    },
  });
  return { controller, calls, frame, controls, status, setLoaded(value: boolean) { loaded = value; }, beforeScan(fn: () => void) { beforeScan = fn; }, invalidate() { invalidation?.(); },
    async done() { await until(() => !controller.getState().running && ['complete', 'paused', 'error'].includes(controller.getState().phase)); } };
}

test('question/review workspaces remain reachable before and after SPA classification, preserving study defaults', () => {
  for (const context of ['generic', 'chapter', 'think-ladder', 'homework', 'exam'] as PageContext[]) {
    assert.ok(getWorkspaces('zjooc', context).some(view => view.id === 'zjooc-exam'));
    assert.ok(getWorkspaces('chaoxing', context).some(view => view.id === 'page-tools'));
    assert.equal(resolveSceneWorkspace('zjooc', context, 'zjooc-exam'), 'zjooc-exam');
  }
  assert.equal(resolveSceneWorkspace('zjooc', 'chapter'), 'zjooc-study');
  assert.equal(resolveSceneWorkspace('zjooc', 'exam'), 'zjooc-exam');
  assert.equal(resolveSceneWorkspace('chaoxing', 'chapter'), 'chapter-study');
  assert.equal(resolveSceneWorkspace('chaoxing', 'think-ladder'), 'answer');
});

test('AI-only permission permits read-only review but cannot write, finish or paginate', () => {
  const settings = defaultSettings(); settings.features['question-answer'] = false; settings.features['question-extract'] = false;
  assert.ok(canPreviewQuestions(settings));
  for (const action of ['scan', 'inspect', 'read', 'images'] as const) assert.ok(canUseQuestionAnswerOperation(settings, action));
  for (const action of ['write', 'finish', 'flow'] as const) assert.equal(canUseQuestionAnswerOperation(settings, action), false);
  settings.enabled = false;
  assert.equal(canUseQuestionAnswerOperation(settings, 'read'), false);
  assert.equal(canUseQuestionAnswerOperation(settings, 'images'), false);
});

test('partial completed paper reviews reliable answers with filling disabled and reports all skipped reasons', async () => {
  const h = harness();
  h.frame.snapshot.questions = [1, 2, 3, 4, 5].map(question);
  h.frame.snapshot.questions[3].supported = false; h.frame.snapshot.questions[3].reason = '未知题型';
  for (let i = 2; i <= 5; i++) h.controls.set(`q${i}`, control());
  h.controls.set('q3', { ...control(), hasContent: false, complete: false, answer: {} });
  h.controls.set('q5', { ...control(), readable: false, error: '组件状态矛盾' });
  try {
    h.controller.reviewAnswers!(); await h.done();
    assert.equal(h.calls.requests.length, 1); assert.equal(h.calls.requests[0].items.length, 2);
    const state = h.controller.getState();
    assert.equal(state.phase, 'complete'); assert.equal(state.reviewSummary?.reviewed, 2);
    assert.equal(state.reviewSummary?.skipped.length, 3); assert.equal(state.reviewSummary?.completePaper, false);
    assert.match(state.reviewProgress!, /范围仅当前已加载/); assert.ok(state.rows[0].readOnly && state.rows[0].review);
    h.controller.reviewAnswers!(); await h.done(); assert.equal(h.calls.requests.length, 1);
    assert.match(h.controller.getState().reviewProgress!, /无新增请求/); assert.equal(h.calls.writes, 0);
  } finally { h.controller.dispose(); }
});

test('smoke late SPA mounts and discovery invalidation recover within one user click and one provider call', async () => {
  const h = harness(); h.setLoaded(false);
  h.beforeScan(() => { if (h.calls.scans === 3) { h.setLoaded(true); h.invalidate(); } });
  try {
    for (let i = 0; i < 5; i++) h.controller.reviewAnswers!();
    await h.done(); assert.equal(h.calls.requests.length, 1); assert.equal(h.controller.getState().phase, 'complete');
    assert.ok(h.calls.scans >= 4); assert.equal(h.calls.writes, 0);
  } finally { h.controller.dispose(); }
});

test('smoke 分批确认、暂停后只读恢复、复用已完成批次及复检导出', async () => {
  let call = 0;
  const h = harness(async (request, signal) => {
    if (++call === 2) return new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    return parseQuestionReview(request, JSON.stringify({ version: 1, mode: 'review', batchId: request.batchId,
      items: request.items.map(({ questionId, currentAnswer }) => ({ questionId, status: 'pass',
        ...(questionId === 'q-2' ? {} : { suggestedAnswer: currentAnswer }) })) }));
  });
  h.frame.snapshot.questions = [1, 2, 3, 4, 5].map(n => ({ ...question(n), stem: '私密题干'.repeat(6250) }));
  for (let n = 2; n <= 4; n++) h.controls.set(`q${n}`, control());
  h.controls.set('q5', { ...control(), complete: false, hasContent: false, answer: {} });
  const task = () => describeToolboxTask('zjooc-exam', { questionAnswer: h.controller });
  const dom = new JSDOM('', { url: 'https://www.zjooc.cn/ucenter/student/paper/qa?secret=hidden' });
  try {
    h.controller.reviewAnswers!();
    await until(() => Boolean(h.controller.getState().reviewConfirmation));
    assert.deepEqual(h.controller.getState().reviewConfirmation, { batches: 2, requests: 2 });
    assert.equal(call, 0);
    h.controller.confirmReviewBatches!();
    await until(() => call === 2);
    task().action!.run();
    await h.done();
    assert.equal(task().action?.label, '继续复检');
    task().action!.run();
    await until(() => Boolean(h.controller.getState().reviewConfirmation));
    assert.deepEqual(h.controller.getState().reviewConfirmation, { batches: 2, requests: 1 });
    h.controller.confirmReviewBatches!();
    await h.done();
    const state = h.controller.getState();
    assert.equal(state.phase, 'complete');
    assert.equal(h.calls.writes, 0);
    assert.deepEqual(h.calls.requests.map(request => request.items.map(item => item.questionId)), [['q-1', 'q-2', 'q-3'], ['q-4'], ['q-4']]);
    const json = JSON.parse(createQuestionResultsFile(state, 'json', '').content);
    assert.equal(json.reviewSummary.reviewed, 4);
    assert.equal(json.reviewSummary.skipped[0].number, '5');
    assert.ok(json.items[0].review.reviewedAt);
    assert.deepEqual(json.items.map((item: {review: {status: string}}) => item.review.status), ['pass','uncertain','pass','pass','skipped']);
    const txt = createQuestionResultsFile(state, 'txt', '').content;
    assert.match(txt, /已复检 4\/5/);
    assert.match(txt, /未提供独立答案/);
    assert.match(txt, /跳过第 5 题/);
    const diagnostic = pageDiagnosticText({ ...state, message: 'API Key secret' }, dom.window.document);
    assert.match(diagnostic, /浙学.*考试/);
    assert.doesNotMatch(diagnostic, /私密题干|secret|hidden|https/);
    h.controller.reviewAnswers!(); await h.done();
    assert.equal(call, 3);
  } finally { h.controller.dispose(); dom.window.close(); }
});

test('empty page times out without charge and the same review action can retry after loading', async () => {
  const h = harness(); h.setLoaded(false);
  try {
    h.controller.reviewAnswers!(); await h.done(); assert.equal(h.calls.requests.length, 0);
    assert.match(h.controller.getState().reviewError!, /无需先识别/);
    h.setLoaded(true); h.controller.reviewAnswers!(); await h.done();
    assert.equal(h.calls.requests.length, 1); assert.equal(h.controller.getState().reviewError, undefined);
  } finally { h.controller.dispose(); }
});

test('smoke model configuration failure is recoverable without classifying the page as disconnected', async () => {
  const h = harness(); h.status.ai.authorized = false;
  try {
    h.controller.reviewAnswers!(); await h.done(); assert.equal(h.calls.requests.length, 0);
    assert.match(h.controller.getState().reviewError!, /授权/);
    assert.equal(h.controller.getState().connection, 'connected');
    h.status.ai.authorized = true; h.controller.reviewAnswers!(); await h.done(); assert.equal(h.calls.requests.length, 1);
  } finally { h.controller.dispose(); }
});

test('stopping during loading cancels discovery before any model request', async () => {
  const h = harness(); h.setLoaded(false);
  try {
    h.controller.reviewAnswers!(); await until(() => h.calls.scans > 0); h.controller.stop(); await h.done();
    assert.equal(h.calls.requests.length, 0); assert.equal(h.controller.getState().phase, 'paused');
  } finally { h.controller.dispose(); }
});

test('disabled Zjooc answers remain reliably readable while contradictory component markers are rejected', async () => {
  const dom = new JSDOM(zjoocExamFixture(), { url: 'https://www.zjooc.cn/ucenter/student/paper/qa' });
  const win = dom.window as unknown as Window;
  try {
    for (const node of dom.window.document.querySelectorAll<HTMLInputElement>('input')) node.disabled = true;
    let inspection = inspectZjoocQuestionPage(win); const entry = inspection.entries[0];
    const before = readQuestionControl(win, entry); assert.equal(before.ready, false); assert.equal(before.readable, true);
    const response = await handleAnswerPageCommand(win, { action: 'read', documentKey: inspection.snapshot.documentKey, scopeKey: inspection.snapshot.scopeKey, key: entry.snapshot.key, fingerprint: entry.snapshot.fingerprint });
    assert.equal(response.control?.readable, true); assert.equal(response.control?.complete, true);
    entry.root.querySelector('[aria-checked=true]')!.classList.remove('is-checked');
    inspection = inspectZjoocQuestionPage(win); assert.equal(readQuestionControl(win, inspection.entries[0]).readable, false);
  } finally { dom.window.close(); }
});

test('generic refreshed page mounts a fixed review action even with filling/extraction disabled and stale preview', async () => {
  const dom = new JSDOM('<title>加载中</title><body><div id="app"></div></body>', { url: 'https://www.zjooc.cn/ucenter/student/paper/qa' });
  const h = harness(); h.setLoaded(false);
  const previous = new Map(['window', 'document', 'location', 'AbortController', 'chrome'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, location: dom.window.location, AbortController: dom.window.AbortController,
    chrome: { runtime: { sendMessage: async () => ({ ok: false, error: 'offline test' }), onMessage: { addListener() {}, removeListener() {} } }, storage: { onChanged: { addListener() {}, removeListener() {} } } } })) Object.defineProperty(globalThis, key, { configurable: true, value });
  let view: ReturnType<typeof createPageToolsView> | undefined;
  try {
    const settings = defaultSettings(); settings.features['question-answer'] = false; settings.features['question-extract'] = false;
    view = createPageToolsView({ getSettings: () => settings, saveSettings: async () => {}, extract: async () => ({ ok: false, error: 'unused' }), openSettings: async () => {}, getApiStatus: async () => { throw new Error('unused'); }, questionAnswer: h.controller });
    dom.window.document.body.append(view.element, view.actions!); view.update(settings, false);
    const button = view.actions!.querySelector<HTMLButtonElement>('[data-answer-action=review]')!;
    assert.ok(button); assert.equal(button.hidden, false); assert.equal(button.disabled, false);
    h.invalidate(); assert.equal(button.disabled, false); button.click(); await h.done();
    assert.equal(button.hidden, false); assert.equal(button.disabled, false); assert.match(view.element.textContent!, /仍未读取到题目/);
  } finally {
    view?.dispose(); h.controller.dispose(); await new Promise(resolve => setTimeout(resolve, 5)); dom.window.close();
    for (const [key, descriptor] of previous) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  }
});

test('broker restores invalidated read scope but never recovers writes or accepts a different paper', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  class Events {
    listeners: Array<(value?: never) => void> = [];
    addListener(listener: (value?: never) => void) { this.listeners.push(listener); }
    emit(value?: unknown) { for (const listener of this.listeners) listener(value as never); }
  }
  const connected = new Events(); const messages = new Events(); const disconnected = new Events();
  const pageCommands: string[] = []; const responses = new Map<string, { result?: unknown; error?: string }>();
  const snapshot = { documentKey: 'doc', scopeKey: 'paper', scene: 'exam', questions: [question()], complete: false, allLoaded: true, canSave: false, canSubmit: false };
  const port = { name: 'toolbox:question-answer:frames:v1', sender: { id: 'test', frameId: 0, documentId: 'document', url: 'https://www.zjooc.cn/ucenter/student/paper/qa', tab: { id: 1 } },
    onMessage: messages, onDisconnect: disconnected, disconnect() { disconnected.emit(); },
    postMessage(value: { kind: string; id: string; command?: { action: string }; result?: unknown; error?: string }) {
      if (value.kind === 'response') { responses.set(value.id, value); return; }
      if (value.kind !== 'page-request') return;
      pageCommands.push(value.command!.action);
      const result = value.command!.action === 'inspect' ? { ok: true, snapshot: structuredClone(snapshot) } : { ok: true, control: control() };
      queueMicrotask(() => messages.emit({ kind: 'page-result', id: value.id, result }));
    },
  };
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: { id: 'test', getURL: (path: string) => `chrome-extension://test/${path}`, onConnect: connected },
    storage: { local: { setAccessLevel: async () => {}, get: async () => ({ 'toolbox.settings.v1': defaultSettings() }) } }, tabs: { onRemoved: new Events() } } });
  try {
    const { installQuestionAnswerBroker } = await import('../src/features/question-answer/background'); installQuestionAnswerBroker(); connected.emit(port);
    const request = async (command: Record<string, unknown>) => {
      const id = crypto.randomUUID(); messages.emit({ kind: 'request', id, operation: 'page', frameId: 0, documentId: 'document', command });
      await until(() => responses.has(id)); return responses.get(id)!;
    };
    const identity = { documentKey: 'doc', scopeKey: 'paper', key: 'q1', fingerprint: 'fp1' };
    messages.emit({ kind: 'invalidate', id: 'late-mount' });
    const read = await request({ action: 'read', ...identity });
    assert.equal(read.error, undefined); assert.deepEqual(pageCommands, ['inspect', 'read']);
    messages.emit({ kind: 'invalidate', id: 'late-write' });
    assert.match((await request({ action: 'write', ...identity, expectedVersion: 'v1', answer: { choices: ['a'] }, replace: true })).error!, /离开当前答题范围/);
    assert.deepEqual(pageCommands, ['inspect', 'read']);
    snapshot.scopeKey = 'different-paper';
    assert.match((await request({ action: 'read', ...identity })).error!, /离开当前答题范围/);
    assert.deepEqual(pageCommands, ['inspect', 'read', 'inspect']);
  } finally {
    disconnected.emit(); await new Promise(resolve => setTimeout(resolve, 2));
    if (previous) Object.defineProperty(globalThis, 'chrome', previous); else Reflect.deleteProperty(globalThis, 'chrome');
  }
});
