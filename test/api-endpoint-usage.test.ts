import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { API_SETTINGS_KEY, emptyApiConfig, normalizeApiConfig, normalizeApiEndpoint, normalizeApiSettings, validateApiConfig, validateApiSettings } from '../src/features/api-settings/types';
import { mountApiSettings } from '../src/features/api-settings/ui';
import { BACKUP_FORMAT, validateConfigBackup } from '../src/features/config-backup/format';
import { requestChatCompletion } from '../src/features/api-settings/metered-client';
import { generateQuestionReview, type QuestionReviewRequest } from '../src/features/question-answer/review';
import { ACTIVITY_SETTINGS, USAGE_KEY, defaultActivitySettings, emptyLedger, readUsage, type ActivityStatus, type TokenUsage } from '../src/features/activity/types';
import { mountActivitySettings, usageSummary } from '../src/features/activity/ui';

const host = 'https://gateway.example';
const config = { ...emptyApiConfig(), endpoint: host + '/v1/chat/completions', apiKey: 'test-key', model: 'test-model' };

test('smoke endpoint completion only expands roots, version segments and unfinished chat paths', () => {
  for (const path of ['', '/v1', '/api/paas/v4', '/openai/V2.1']) {
    assert.equal(normalizeApiEndpoint(host + path + '/，'), host + path + '/chat/completions');
  }
  for (const path of ['/chat', '/v1/chat']) assert.equal(normalizeApiEndpoint(host + path), host + path + '/completions');
  for (const path of ['/v1/chat/completions', '/v1/responses', '/api/custom-chat', '/openai/deployments/foo/completions']) {
    assert.equal(normalizeApiEndpoint(host + path), host + path);
  }
  for (const path of ['/', '/v1', '/chat']) assert.equal(normalizeApiEndpoint(' ' + host + path + '/； ', true), host + path);
  assert.equal(normalizeApiEndpoint(host + '.'), host + './chat/completions');
  assert.equal(normalizeApiEndpoint(host + '/v1/responses.%3B/'), host + '/v1/responses.');
  for (const invalid of ['invalid', 'http://gateway.example/v1', 'https://me@gateway.example/chat', host + '/v1?', host + '/chat#x']) {
    assert.equal(normalizeApiEndpoint(invalid), invalid);
    assert.throws(() => validateApiConfig({ ...config, endpoint: invalid }), /API 地址/);
  }
});

test('host casing produces the same saved endpoint and pricing identity in both modes', async t => {
  storageMock(t);
  const { apiIdentity } = await import('../src/features/activity/usage-background');
  for (const preserveEndpoint of [false, true]) {
    const upper = normalizeApiConfig({ ...config, endpoint: 'https://API.DEEPSEEK.COM/v1', preserveEndpoint });
    const lower = normalizeApiConfig({ ...config, endpoint: 'https://api.deepseek.com/v1', preserveEndpoint });
    assert.equal(upper.endpoint, preserveEndpoint ? 'https://api.deepseek.com/v1' : 'https://api.deepseek.com/v1/chat/completions');
    assert.equal(upper.endpoint, lower.endpoint);
    assert.equal(await apiIdentity(upper), await apiIdentity(lower));
  }
});

test('backup and profile validation preserve an explicit opt-in and identify an invalid model', () => {
  const api = { ...config, preserveEndpoint: true, endpoint: host + '/chat' };
  const backup = { format: BACKUP_FORMAT, version: 1, exportedAt: new Date().toISOString(), api };
  assert.deepEqual(validateConfigBackup(backup).api, api);
  assert.throws(() => validateConfigBackup({ ...backup, api: { ...api, preserveEndpoint: 'true' } }), /备份格式/);
  const profiles = normalizeApiSettings(api);
  assert.deepEqual(validateConfigBackup({ format: BACKUP_FORMAT, version: 2, exportedAt: backup.exportedAt, apiProfiles: profiles }).apiProfiles, profiles);
  assert.equal(Object.hasOwn(normalizeApiConfig({ ...api, preserveEndpoint: false }), 'preserveEndpoint'), false);
  for (const invalid of [{ preserveEndpoint: null }, { endpoint: 'http://gateway.example' }]) {
    assert.throws(() => validateApiSettings({ version: 2, profiles: [{ ...profiles.profiles[0], name: '旧模型', config: { ...api, ...invalid } }] }), /「旧模型」/);
  }
});

test('usage accepts provider aliases and null details while enforcing token bounds', () => {
  const usage = { input_tokens: 6, output_tokens: 4, cache_read_input_tokens: 2, reasoning_tokens: 3 };
  assert.deepEqual(readUsage({ ...usage, prompt_tokens_details: null, completion_tokens_details: { reasoning_tokens: null } }),
    { input: 6, output: 4, cached: 2, reasoning: 3 });
  assert.deepEqual(readUsage({ ...usage, prompt_tokens: 5, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 1 }, completion_tokens_details: { reasoning_tokens: 2 } }),
    { input: 5, output: 3, cached: 1, reasoning: 2 });
  assert.deepEqual(readUsage({ ...usage, cache_read_input_tokens: null, reasoning_tokens: null }), { input: 6, output: 4, cached: 0, reasoning: 0 });
  for (const invalid of [{ input_tokens: -1 }, { output_tokens: 1_000_000_001 }, { input_tokens: Number.MAX_SAFE_INTEGER + 1 },
    { cache_read_input_tokens: 2.5 }, { cache_read_input_tokens: 7 }, { reasoning_tokens: 5 }]) {
    assert.equal(readUsage({ ...usage, ...invalid }), undefined);
  }
});

function replaceGlobal(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key); });
}

function storageMock(t: TestContext, data: Record<string, unknown> = {}) {
  replaceGlobal(t, 'chrome', {
    permissions: { contains: async () => false },
    storage: { local: { setAccessLevel: async () => {}, get: async (key: string) => ({ [key]: structuredClone(data[key]) }),
      set: async (patch: Record<string, unknown>) => { Object.assign(data, structuredClone(patch)); } } },
  });
  return data;
}

test('smoke 发送前取消撤销预留，长复检可计费，发送后中断保留未知用量', async t => {
  const data = storageMock(t);
  const { apiIdentity, readLedger } = await import('../src/features/activity/usage-background');
  const pricing = { identity: await apiIdentity(config), input: 1, output: 1, cached: 0 };
  const before = new AbortController();
  const after = new AbortController();
  Object.defineProperty(data, ACTIVITY_SETTINGS, { get() {
    before.abort();
    return { ...defaultActivitySettings(), budget: 1, pricing };
  } });
  const request: QuestionReviewRequest = { batchId: 'long', items: Array.from({ length: 100 }, (_, i) => ({
    questionId: `q-${i + 1}`, question: { kind: 'completion', stem: '简答题', options: [], fields: [{ id: 'a' }], children: [], imageLabels: [] },
    currentAnswer: { texts: ['甲'.repeat(300)] }, images: [],
  })) };
  const content = JSON.stringify({ version: 1, mode: 'review', batchId: request.batchId,
    items: request.items.map(item => ({ questionId: item.questionId, status: 'pass', suggestedAnswer: item.currentAnswer })) });
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++calls === 1) return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000, completion_tokens: 12000 } });
    after.abort();
    throw new DOMException('cancelled', 'AbortError');
  });
  await assert.rejects(requestChatCompletion(config, [], before.signal), { code: 'cancelled' });
  const unspent = await readLedger();
  assert.deepEqual([calls, unspent.requests, unspent.unknown, unspent.pending.length], [0, 0, 0, 0]);
  const result = await generateQuestionReview({ ...config, stream: false }, request, new AbortController().signal);
  assert.equal(result.items.length, 100);
  assert.ok(result.items.every(item => item.status === 'pass'));
  assert.equal((await readLedger()).cost, 0.013);
  await assert.rejects(requestChatCompletion(config, [], after.signal), { code: 'cancelled' });
  const sent = await readLedger();
  assert.deepEqual([calls, sent.requests, sent.unknown, sent.pending.length], [2, 2, 1, 0]);
});

for (const status of [200, 400, 422]) test('third-party SSE meters one request with initial HTTP ' + status, async t => {
  storageMock(t);
  const { readLedger } = await import('../src/features/activity/usage-background');
  const bodies: Record<string, unknown>[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    signals.push(init.signal);
    if (bodies.length === 1 && status !== 200) return new Response('Unknown field STREAM_OPTIONS', { status });
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"choices":[],"usage":{"input_tokens":6,"output_tokens":3}}\n\ndata: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } });
  });
  const usages: TokenUsage[] = [];
  assert.equal(await requestChatCompletion(config, [], new AbortController().signal, undefined, { onUsage: u => usages.push(u) }), 'ok');
  assert.deepEqual(usages, [{ input: 6, output: 3, cached: 0, reasoning: 0 }]);
  const body = { model: config.model, messages: [], stream: true };
  assert.deepEqual(bodies, [{ ...body, stream_options: { include_usage: true } }, ...(status === 200 ? [] : [body])]);
  assert.ok(signals.every(signal => signal === signals[0]));
  const ledger = await readLedger();
  assert.equal(ledger.requests, 1); assert.deepEqual(ledger.pending, []);
  assert.equal(ledger.input, 6); assert.equal(ledger.output, 3); assert.equal(ledger.unknown, 1);
});

test('only a matching parameter rejection retries, and explicit refusals cost zero without prices', async t => {
  storageMock(t);
  const { readLedger } = await import('../src/features/activity/usage-background');
  for (const [status, detail, calls] of [[401, 'unrecognized', 1], [400, 'bad model', 1], [422, 'extra_forbidden', 2]] as const) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(detail, { status }));
    await assert.rejects(requestChatCompletion(config, [], new AbortController().signal), { httpStatus: status });
    assert.equal(fetch.mock.callCount(), calls);
    fetch.mock.restore();
    const ledger = await readLedger();
    assert.equal(ledger.unknown, 0); assert.equal(ledger.cost, 0); assert.deepEqual(ledger.pending, []);
  }
});

test('pricing follows a stored model when all are disabled or unauthorized, and requires a model', async t => {
  const data = storageMock(t);
  const { apiIdentity } = await import('../src/features/activity/usage-background');
  const { activityStatus, activityRoutes } = await import('../src/features/activity/background');
  const save = activityRoutes['toolbox:activity:save'].handle;
  const empty = await activityStatus();
  const settings = { retentionDays: 1, budget: 2 };
  const pricing = { input: 1, cached: 0, output: 2 };
  await assert.rejects(save({ identity: empty.identity, settings: { ...settings, pricing } }, {}), /请先添加并保存至少一个模型后再设置单价/);
  await save({ identity: empty.identity, settings }, {});
  assert.equal((await activityStatus()).settings.budget, 2);
  const profiles = normalizeApiSettings(config);
  const first = profiles.profiles[0]; first.enabled = false; first.priority = 2;
  profiles.profiles.push({ ...first, id: 'second', priority: 1, config: { ...config, model: 'second' } });
  data[API_SETTINGS_KEY] = profiles;
  const identity = await apiIdentity(config);
  assert.notEqual(identity, empty.identity);
  for (const enabled of [false, true]) {
    profiles.profiles.forEach(p => { p.enabled = enabled; });
    const status = await activityStatus('removed');
    assert.equal(status.identity, identity); assert.equal(status.model, config.model);
  }
  await assert.rejects(save({ identity: empty.identity, settings: { ...settings, pricing } }, {}), /已变化/);
  await save({ identity, settings: { ...settings, pricing } }, {});
  assert.deepEqual((await activityStatus()).settings.pricing, { ...pricing, identity });
  const secondId = await apiIdentity(profiles.profiles[1].config);
  assert.equal((await activityStatus(secondId)).identity, secondId);
});

function settingsPage(t: TestContext) {
  const dom = new JSDOM('<main></main>');
  replaceGlobal(t, 'document', dom.window.document);
  replaceGlobal(t, 'CustomEvent', dom.window.CustomEvent);
  t.after(() => dom.window.close());
  return { dom, root: dom.window.document.querySelector('main')! };
}

test('editor previews the effective endpoint without rewriting the field and saves the chosen mode', async t => {
  const { dom, root } = settingsPage(t);
  const settings = normalizeApiSettings(config);
  replaceGlobal(t, 'chrome', { permissions: { request: async () => true }, runtime: { sendMessage: async (message: { type: string; settings: typeof settings }) => {
    if (message.type === 'toolbox:api:profiles') return { ok: true, value: structuredClone(settings) };
    settings.profiles = message.settings.profiles;
    return { ok: true };
  } } });
  const dispose = mountApiSettings(root);
  t.after(dispose);
  const dialog = root.querySelector('dialog')!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  await t.waitFor(() => assert.ok(root.querySelector('.model-name')));
  const edit = () => root.querySelector<HTMLButtonElement>('.model-name')!.click();
  const field = root.querySelector<HTMLInputElement>('#api-endpoint')!;
  const preserve = root.querySelector<HTMLInputElement>('#api-preserve-endpoint')!;
  const preview = root.querySelector('#endpoint-preview')!;
  edit();
  field.value = host + '/chat/';
  field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  field.dispatchEvent(new dom.window.Event('blur'));
  assert.equal(field.value, host + '/chat/');
  assert.equal(preview.textContent, '实际请求地址：' + host + '/chat/completions');
  preserve.click();
  assert.equal(preview.textContent, '实际请求地址：' + host + '/chat');
  root.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
  await t.waitFor(() => assert.equal(dialog.open, false));
  assert.equal(settings.profiles[0].config.preserveEndpoint, true);
  edit();
  assert.equal(field.value, host + '/chat'); assert.equal(preserve.checked, true);
  root.querySelector<HTMLButtonElement>('.apply-preset')!.click();
  assert.equal(preserve.checked, false);
});

test('local storage updates refresh both usage views and preserve the budget draft with no models', async t => {
  const { root } = settingsPage(t);
  const status: ActivityStatus = { settings: defaultActivitySettings(), ledger: emptyLedger(), identity: 'empty', model: '', models: [], priced: false, historyCount: 0 };
  type Listener = (changes: Record<string, unknown>, area: string) => void;
  const listeners = new Set<Listener>();
  const sendMessage = t.mock.fn(async () => ({ ok: true, value: structuredClone(status) }));
  replaceGlobal(t, 'chrome', { runtime: { sendMessage }, storage: { onChanged: {
    addListener: (listener: Listener) => listeners.add(listener), removeListener: (listener: Listener) => listeners.delete(listener),
  } } });
  const dispose = mountActivitySettings(root);
  try {
    const usage = root.querySelector('[data-activity=usage]')!;
    const budget = root.querySelector<HTMLInputElement>('#usage-budget')!;
    await t.waitFor(() => assert.equal(usage.textContent, usageSummary(status)));
    for (const id of ['usage-model', 'usage-input', 'usage-cached', 'usage-output']) assert.ok(root.querySelector<HTMLInputElement>('#' + id)!.disabled);
    assert.equal(budget.disabled, false); budget.value = '12';
    const notify = (key: string, area = 'local') => listeners.forEach(fn => fn({ [key]: {} }, area));
    notify(USAGE_KEY, 'sync'); notify('unrelated');
    assert.equal(sendMessage.mock.callCount(), 1);
    Object.assign(status.ledger, { requests: 1, input: 8, output: 5 });
    notify(USAGE_KEY);
    await t.waitFor(() => assert.equal(usage.textContent, usageSummary(status)));
    assert.equal(root.querySelector('[data-stat=input]')!.textContent, '8');
    status.settings.budget = 5;
    notify(ACTIVITY_SETTINGS);
    await t.waitFor(() => assert.equal(usage.textContent, usageSummary(status)));
    assert.equal(root.querySelector('[data-stat=remaining]')!.textContent, '¥5.0000');
    assert.equal(budget.value, '12');
  } finally { dispose(); }
  assert.equal(listeners.size, 0);
});
