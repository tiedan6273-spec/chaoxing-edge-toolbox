import { UPDATE_API_ORIGIN, UPDATE_REPOSITORY, isReleaseVersion, releaseDownloadUrl, releasePageUrl,
  type BuildInfo, type UpdateCandidate, type UpdateResult } from './types';

const MAX_RESPONSE_BYTES = 1024 * 1024;
const RELEASE_URL = `${UPDATE_API_ORIGIN}/repos/${UPDATE_REPOSITORY}/releases/latest`;

interface CheckOptions {
  installedVersion: string;
  build?: BuildInfo;
  fetch?: typeof globalThis.fetch;
  now?: () => number;
  timeoutMs?: number;
}

class CheckError extends Error {}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function compareVersions(a: string, b: string): number {
  if (!isReleaseVersion(a) || !isReleaseVersion(b)) throw new CheckError('版本格式无效，无法比较更新。');
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

export function normalizeBuildInfo(value: unknown, installedVersion: string): BuildInfo {
  if (!record(value) || value.version !== installedVersion
    || (value.source !== 'github-actions' && value.source !== 'github-release' && value.source !== 'local')) {
    return { version: installedVersion, source: 'local' };
  }
  const build: BuildInfo = { version: installedVersion, source: value.source };
  if (typeof value.commit === 'string' && /^[a-f\d]{40}$/i.test(value.commit)) build.commit = value.commit;
  if (build.source === 'local' && value.dirty === true) build.dirty = true;
  return build;
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text) as unknown; } catch { throw new CheckError('更新来源返回的数据格式无效，请稍后重试。'); }
}

async function readLimited(response: Response): Promise<string> {
  const size = response.headers.get('content-length');
  if (size && Number(size) > MAX_RESPONSE_BYTES) throw new CheckError('更新数据过大，已停止检查。');
  if (!response.body) throw new CheckError('更新来源返回了空数据，请稍后重试。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new CheckError('更新数据过大，已停止检查。');
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}

function textSummary(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 240)
    : '';
}

export async function checkForUpdates(options: CheckOptions): Promise<UpdateResult> {
  const now = options.now?.() ?? Date.now();
  const checkedAt = new Date(Number.isFinite(now) ? now : Date.now()).toISOString();
  const abort = new AbortController();
  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.max(1, Math.min(options.timeoutMs!, 20000)) : 15000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fetcher = options.fetch ?? globalThis.fetch;
  const result = (status: UpdateResult['status'], message: string, candidate?: UpdateCandidate): UpdateResult => (
    candidate ? { status, message, checkedAt, candidate } : { status, message, checkedAt }
  );
  const check = async (): Promise<UpdateResult> => {
    const response = await fetcher(RELEASE_URL, {
      signal: abort.signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (response.status === 404) return result('no-release', '仓库暂未发布正式版。');
    if (!response.ok) {
      throw new CheckError(response.status === 403 || response.status === 429
        ? 'GitHub 暂时限制了更新请求，请稍后重试。' : '无法读取正式版信息，请稍后重试。');
    }
    const release = parseJson(await readLimited(response));
    if (!record(release)) throw new CheckError('正式版数据无效。');
    if (release.draft === true || release.prerelease === true) return result('no-release', '仓库暂未发布正式版。');
    const version = typeof release.tag_name === 'string' && release.tag_name.startsWith('v') ? release.tag_name.slice(1) : '';
    const published = typeof release.published_at === 'string' ? Date.parse(release.published_at) : NaN;
    if (release.draft !== false || release.prerelease !== false || !isReleaseVersion(version)
      || release.html_url !== releasePageUrl(version) || typeof release.published_at !== 'string'
      || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(release.published_at)
      || !Number.isFinite(published) || new Date(published).toISOString().slice(0, 19) !== release.published_at.slice(0, 19)
      || !Array.isArray(release.assets)) {
      throw new CheckError('正式版来源或发布信息无效。');
    }
    const downloadable = release.assets.some(asset => record(asset)
      && asset.name === `chaoxing-edge-toolbox-${version}.zip` && asset.state === 'uploaded'
      && asset.browser_download_url === releaseDownloadUrl(version) && typeof asset.size === 'number' && asset.size > 0);
    const candidate = { version, publishedAt: release.published_at, summary: textSummary(release.body), downloadable };
    const comparison = compareVersions(version, options.installedVersion);
    if (comparison > 0) return result('available', downloadable ? `发现新正式版 v${version}。` : '新正式版暂未提供安装包。', candidate);
    if (comparison < 0) return result('local-newer', '当前安装版本高于最新正式版。', candidate);
    return result('up-to-date', '当前安装版本与最新正式版一致。', candidate);
  };
  try {
    return await Promise.race([
      check(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          abort.abort();
          reject(new CheckError('检查更新超时，请稍后重试。'));
        }, timeoutMs);
      }),
    ]);
  } catch (error) {
    return result('error', error instanceof CheckError ? error.message : '检查更新失败，请检查网络后重试。');
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    abort.abort();
  }
}
