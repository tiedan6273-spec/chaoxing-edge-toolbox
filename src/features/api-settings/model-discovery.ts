import { apiOrigin, normalizeApiEndpoint } from './types';

/** Only the endpoint explicitly configured by the user may receive their provider credential. */
export function modelDirectory(endpoint: string): URL {
  const value = normalizeApiEndpoint(endpoint);
  apiOrigin(value);
  const url = new URL(value);
  if (!/\/chat\/completions\/?$/.test(url.pathname)) throw new Error('该自定义接口不能推导模型列表地址，请手动填写模型 ID。');
  url.pathname = url.pathname.replace(/\/chat\/completions\/?$/, '/models');
  return url;
}

export async function fetchModelDirectory(url: URL, key: string, signal: AbortSignal, request = fetch): Promise<string[]> {
  apiOrigin(url.href);
  const response = await request(url.href, { headers: { Accept: 'application/json', Authorization: 'Bearer ' + key },
    method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', signal });
  if (!response.ok) throw new Error('服务商未返回模型列表（HTTP ' + response.status + '），仍可手动填写。');
  const limit = 1_048_576;
  const reader = response.body?.getReader();
  if (!reader) throw new Error('服务商返回了空响应。');
  const decoder = new TextDecoder(); let payload = '', count = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      count += value.byteLength;
      if (count > limit) { await reader.cancel(); throw new Error('模型列表过大，请手动填写。'); }
      payload += decoder.decode(value, { stream: true });
    }
    payload += decoder.decode();
  } finally { reader.releaseLock(); }
  let data: unknown;
  try { data = JSON.parse(payload); } catch { throw new Error('服务商返回的不是有效模型列表。'); }
  if (!data || typeof data !== 'object' || !('data' in data) || !Array.isArray(data.data)) throw new Error('服务商不支持标准模型列表，请手动填写。');
  const ids = new Set<string>();
  for (const entry of data.data) {
    if (typeof entry?.id === 'string' && entry.id !== key && /^[a-zA-Z0-9][a-zA-Z0-9:.@_+/-]{0,199}$/.test(entry.id)) ids.add(entry.id);
    if (ids.size >= 500) break;
  }
  return [...ids].sort();
}
