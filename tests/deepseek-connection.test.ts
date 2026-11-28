import test from 'node:test';
import assert from 'node:assert/strict';
import { presetApiConfig } from '../src/features/api-settings/presets';
import { needsDeepSeekRepair, repairDeepSeekConfig } from '../src/features/api-settings/deepseek';
import { ModelRequestError, requestChatCompletion } from '../src/features/api-settings/model-client';
import { API_SETTINGS_KEY, normalizeApiSettings, type ApiSettings } from '../src/features/api-settings/types';
import { ACTIVITY_SETTINGS, USAGE_KEY, emptyLedger, type ActivitySettings, type UsageLedger } from '../src/features/activity/types';

const oldConfig = { ...presetApiConfig('deepseek-1017'), model: 'deepseek-v4.1-flash-1017', apiKey: 'fake-only', stream: false };
const config = repairDeepSeekConfig(oldConfig);
const signal = () => new AbortController().signal;
const messages = [{ role: 'user' as const, content: '本地测试' }];

test('official presets use the documented API ID; explicit repair keeps key and third-party IDs', () => {
  assert.equal(presetApiConfig('deepseek-1017').model, 'deepseek-flash');
  assert.equal(presetApiConfig('deepseek-custom-1017').endpoint, '');
  assert.equal(needsDeepSeekRepair(oldConfig), true);
  assert.deepEqual(config, { ...oldConfig, model: 'deepseek-flash' });
  for (const endpoint of ['https://gateway.example/v1/chat/completions', 'https://api.deepseek.com.evil.example/chat/completions', 'https://api.deepseek.com/anthropic/messages']) {
    const custom = { ...oldConfig, endpoint };
    assert.equal(needsDeepSeekRepair(custom), false); assert.deepEqual(repairDeepSeekConfig(custom), custom);
  }
});

test('official short connection test disables thinking while normal searches and custom models keep their options', async () => {
  const previous = globalThis.fetch; const bodies: Record<string, unknown>[] = [];
  globalThis.fetch = async (_, init) => {
    bodies.push(JSON.parse(init!.body as string));
    return Response.json({ choices: [{ message: { content: '连接成功' }, finish_reason: 'stop' }] });
  };
  try {
    await requestChatCompletion(config, messages, signal(), undefined, { connectionTest: true });
    await requestChatCompletion(config, messages, signal());
    await requestChatCompletion({ ...oldConfig, endpoint: 'https://gateway.example/chat/completions' }, messages, signal(), undefined, { connectionTest: true });
    assert.deepEqual(bodies[0].thinking, { type: 'disabled' }); assert.equal(bodies[0].max_tokens, 64);
    assert.equal(bodies[0].model, 'deepseek-flash'); assert.equal(bodies[1].thinking, undefined);
    assert.equal(bodies[2].model, oldConfig.model); assert.equal(bodies[2].thinking, undefined);
    assert.equal(bodies.length, 3);
  } finally { globalThis.fetch = previous; }
});

test('DeepSeek model, auth, balance and rate errors are classified without echoing server credentials', async () => {
  const previous = globalThis.fetch;
  try {
    for (const [status, code] of [[400, 'model'], [401, 'auth'], [402, 'balance'], [404, 'model'], [422, 'model'], [429, 'rate-limit'], [503, 'server']] as const) {
      globalThis.fetch = async () => Response.json({ error: { code: 'model_not_found', message: 'Model Not Exist fake-only Bearer secret' } }, { status });
      await assert.rejects(requestChatCompletion(oldConfig, messages, signal()), error => {
        assert.ok(error instanceof ModelRequestError); assert.equal(error.code, code); assert.equal(error.httpStatus, status);
        assert.ok(!error.message.includes('fake-only') && !error.message.includes('Bearer secret'));
        if (code === 'model') assert.match(error.message, /deepseek-flash/);
        return true;
      });
    }
  } finally { globalThis.fetch = previous; }
});

function storageMock(data: Record<string, unknown>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: {
    runtime: { id: 'test', getURL: (p: string) => `chrome-extension://test/${p}` },
    permissions: { contains: async () => true, remove: async () => true },
    storage: { local: { setAccessLevel: async () => {}, get: async (keys: string | string[]) => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(k => [k, structuredClone(data[k])])),
      set: async (values: Record<string, unknown>) => { Object.assign(data, structuredClone(values)); } } },
  } });
  return () => { if (previous) Object.defineProperty(globalThis, 'chrome', previous); else Reflect.deleteProperty(globalThis, 'chrome'); };
}

test('rejected connection requests do not block the next corrected request as unknown spending', async () => {
  const data: Record<string, unknown> = {}; const restore = storageMock(data); const previous = globalThis.fetch;
  try {
    const { apiIdentity } = await import('../src/features/activity/usage-background');
    const { requestChatCompletion: metered } = await import('../src/features/api-settings/metered-client');
    const identity = await apiIdentity(config);
    data[ACTIVITY_SETTINGS] = { retentionDays: 7, budget: 1, prices: { [identity]: { identity, input: 1, cached: 0.1, output: 2 } } };
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      return calls === 1 ? Response.json({ error: {} }, { status: 401 })
        : Response.json({ usage: { prompt_tokens: 2, completion_tokens: 1 }, choices: [{ message: { content: '连接成功' }, finish_reason: 'stop' }] });
    };
    await assert.rejects(metered(config, messages, signal()), /鉴权/);
    assert.equal((data[USAGE_KEY] as UsageLedger).unknown, 0);
    assert.equal(await metered(config, messages, signal()), '连接成功');
    assert.equal(calls, 2); assert.equal((data[USAGE_KEY] as UsageLedger).unknown, 0);
    assert.equal((data[USAGE_KEY] as UsageLedger).pending.length, 0);
  } finally { globalThis.fetch = previous; restore(); }
});

test('ambiguous network failures still stop budgeted follow-up requests', async () => {
  const data: Record<string, unknown> = {}; const restore = storageMock(data); const previous = globalThis.fetch;
  try {
    const { apiIdentity } = await import('../src/features/activity/usage-background');
    const { requestChatCompletion: metered } = await import('../src/features/api-settings/metered-client');
    const identity = await apiIdentity(config);
    data[ACTIVITY_SETTINGS] = { retentionDays: 7, budget: 1, prices: { [identity]: { identity, input: 1, cached: 0.1, output: 2 } } };
    globalThis.fetch = async () => { throw new TypeError('local network mock'); };
    await assert.rejects(metered(config, messages, signal()), /未获得/);
    assert.equal((data[USAGE_KEY] as UsageLedger).unknown, 1);
    await assert.rejects(metered(config, messages, signal()), /未知/);
  } finally { globalThis.fetch = previous; restore(); }
});

test('saving an explicit official ID repair carries its prices and preserves other profiles and usage', async () => {
  const settings = normalizeApiSettings(oldConfig);
  settings.profiles[0].priority = 7;
  settings.profiles.push({ id: 'custom', name: '第三方', priority: 2, enabled: false, config: { ...oldConfig, endpoint: 'https://gateway.example/chat/completions' } });
  const data: Record<string, unknown> = { [API_SETTINGS_KEY]: settings, [USAGE_KEY]: { ...emptyLedger(), cost: 0.2, unknown: 1 } };
  const restore = storageMock(data);
  try {
    const { apiIdentity } = await import('../src/features/activity/usage-background');
    const { apiSettingsRoutes } = await import('../src/features/api-settings/background');
    const identity = await apiIdentity(oldConfig);
    data[ACTIVITY_SETTINGS] = { retentionDays: 7, budget: 1, pricing: { identity, input: 1, cached: 0.1, output: 2 } };
    const next = structuredClone(settings); next.profiles[0].config = repairDeepSeekConfig(next.profiles[0].config);
    await apiSettingsRoutes['toolbox:api:profiles-save'].handle({ settings: next }, {});
    const saved = data[API_SETTINGS_KEY] as ApiSettings;
    assert.equal(saved.profiles[0].config.apiKey, 'fake-only'); assert.equal(saved.profiles[0].priority, 7);
    assert.deepEqual(saved.profiles[1], settings.profiles[1]);
    const activity = data[ACTIVITY_SETTINGS] as ActivitySettings;
    assert.equal(activity.prices?.[await apiIdentity(config)].output, 2);
    assert.equal((data[USAGE_KEY] as UsageLedger).cost, 0.2); assert.equal((data[USAGE_KEY] as UsageLedger).unknown, 1);
  } finally { restore(); }
});
