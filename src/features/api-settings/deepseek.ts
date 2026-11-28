import type { ApiConfig } from './types';

export const DEEPSEEK_OFFICIAL_MODEL = 'deepseek-flash';
export const DEEPSEEK_VERSION_MODEL = 'deepseek-v4.1-flash-1017';
export function isOfficialDeepSeek(config: Pick<ApiConfig, 'endpoint'>): boolean {
  try {
    const url = new URL(config.endpoint);
    return url.protocol === 'https:' && url.hostname === 'api.deepseek.com' && !url.port
      && /^\/(?:v1\/)?chat\/completions\/?$/.test(url.pathname);
  } catch { return false; }
}
/** Only the known official-host/version-ID mismatch is eligible for explicit repair. */
export function needsDeepSeekRepair(config: ApiConfig): boolean {
  return isOfficialDeepSeek(config) && config.model === DEEPSEEK_VERSION_MODEL;
}
export function repairDeepSeekConfig(config: ApiConfig): ApiConfig {
  return needsDeepSeekRepair(config) ? { ...config, model: DEEPSEEK_OFFICIAL_MODEL } : { ...config };
}
