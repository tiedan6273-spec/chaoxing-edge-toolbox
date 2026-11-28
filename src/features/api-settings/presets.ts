import { emptyApiConfig, normalizeApiEndpoint, type ApiConfig } from './types';

export interface ApiPreset { id: string; name: string; endpoint: string; model: string; images: boolean; note: string; docs: string }
/** Official API IDs and third-party deployment IDs are separate explicit choices. */
export const API_PRESETS: readonly ApiPreset[] = [
  { id: 'deepseek-1017', name: 'DeepSeek V4.1 Flash 1017 · 官方直连', endpoint: 'https://api.deepseek.com', model: 'deepseek-flash', images: true,
    note: '官方实际调用 ID 为 deepseek-flash，对应 V4.1-Flash-1017。请使用 DeepSeek 开放平台的 API Key。', docs: 'https://api-docs.deepseek.com/zh-cn/updates/' },
  { id: 'deepseek-official', name: 'DeepSeek 1017 · 官方别名', endpoint: 'https://api.deepseek.com', model: 'deepseek-flash', images: true,
    note: '官方别名 deepseek-flash 当前对应 V4.1-Flash-1017；接口和 ID 均可手动编辑。', docs: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/' },
  { id: 'deepseek-custom-1017', name: 'DeepSeek 1017 · 第三方自定义 ID', endpoint: '', model: 'deepseek-v4.1-flash-1017', images: true,
    note: '保留版本 ID；请填写实际支持该 ID 的第三方 Chat Completions 地址及其 Key。此 ID 不能直接用于官方接口。', docs: 'https://api-docs.deepseek.com/updates/' },
  { id: 'mimo-flash', name: 'MiMo V2.6 Flash · 按量付费', endpoint: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.6-flash', images: true,
    note: '按量付费 API Key 使用此入口；单价请按实际套餐填写。', docs: 'https://mimo.mi.com/docs/en-US/quick-start/summary/first-api-call' },
  { id: 'mimo-pro', name: 'MiMo V2.6 Pro · 按量付费', endpoint: 'https://api.xiaomimimo.com/v1', model: 'mimo-v2.6-pro', images: true,
    note: '按量付费 API Key 使用此入口；单价请按实际套餐填写。', docs: 'https://mimo.mi.com/docs/zh-CN/news/latest/v2-6' },
  { id: 'mimo-plan', name: 'MiMo V2.6 Flash · Token Plan', endpoint: 'https://token-plan-cn.xiaomimimo.com/v1', model: 'mimo-v2.6-flash', images: true,
    note: '使用 Token Plan 专属 Key；本机预算环不代表套餐 Credits 或剩余配额。', docs: 'https://mimo.mi.com/docs/en-US/quick-start/summary/first-api-call' },
];
export function presetApiConfig(id: string): ApiConfig {
  const preset = API_PRESETS.find(p => p.id === id);
  if (!preset) throw new Error('模型预设不存在。');
  return { ...emptyApiConfig(), endpoint: normalizeApiEndpoint(preset.endpoint), model: preset.model, supportsImages: preset.images };
}
