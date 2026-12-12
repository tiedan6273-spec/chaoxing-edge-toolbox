import { checkForUpdates, normalizeBuildInfo } from './checker';
import { isReleaseVersion, type BuildInfo, type PopupUpdateSnapshot, type UpdateResult, type UpdateSnapshot } from './types';

interface UpdateCache {
  buildKey: string;
  result?: UpdateResult;
  lastSuccess?: UpdateResult;
  popupAttemptAt?: number;
  popupNoticeAt?: number;
}

interface UpdateServiceDependencies {
  installedVersion: string;
  readBuildInfo(): Promise<unknown>;
  readCache(): Promise<unknown>;
  writeCache(cache: UpdateCache): Promise<void>;
  check?: typeof checkForUpdates;
  now?: () => number;
}

const DAY = 24 * 60 * 60 * 1000;
const statuses = new Set(['available', 'up-to-date', 'local-newer', 'no-release', 'error']);
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const date = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value));

function readResult(value: unknown): UpdateResult | undefined {
  if (!record(value) || !statuses.has(String(value.status)) || typeof value.message !== 'string' || !date(value.checkedAt)) return;
  const result: UpdateResult = { status: value.status as UpdateResult['status'], message: value.message, checkedAt: value.checkedAt };
  const candidate = value.candidate;
  if (candidate !== undefined) {
    if (!record(candidate) || !isReleaseVersion(candidate.version) || !date(candidate.publishedAt)
      || typeof candidate.summary !== 'string' || typeof candidate.downloadable !== 'boolean') return;
    result.candidate = {
      version: candidate.version, publishedAt: candidate.publishedAt, summary: candidate.summary, downloadable: candidate.downloadable,
    };
  }
  return result;
}

export function createUpdateService(dependencies: UpdateServiceDependencies) {
  const now = dependencies.now ?? Date.now;
  let statePromise: Promise<{ build: BuildInfo; cache: UpdateCache }> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  async function load() {
    const metadata = await dependencies.readBuildInfo().catch((error: unknown) => console.warn('无法读取扩展构建信息', error));
    const build = normalizeBuildInfo(metadata, dependencies.installedVersion);
    const buildKey = JSON.stringify([build.version, build.source, build.commit, Boolean(build.dirty)]);
    const raw = await dependencies.readCache().catch((error: unknown) => console.warn('无法读取更新检查记录', error));
    const cache: UpdateCache = { buildKey };
    if (record(raw)) {
      if (typeof raw.popupAttemptAt === 'number' && Number.isFinite(raw.popupAttemptAt)) cache.popupAttemptAt = raw.popupAttemptAt;
      if (typeof raw.popupNoticeAt === 'number' && Number.isFinite(raw.popupNoticeAt)) cache.popupNoticeAt = raw.popupNoticeAt;
      if (raw.buildKey === buildKey) {
        cache.result = readResult(raw.result);
        const lastSuccess = readResult(raw.lastSuccess);
        if (lastSuccess?.status !== 'error') cache.lastSuccess = lastSuccess;
      }
    }
    return { build, cache };
  }

  const state = () => statePromise ??= load();
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task);
    queue = next.catch(() => undefined);
    return next;
  }
  function recent(time: number | undefined, interval: number): boolean {
    if (time === undefined) return false;
    const elapsed = now() - time;
    return elapsed >= 0 && elapsed < interval;
  }

  async function read(): Promise<UpdateSnapshot> {
    const { build, cache } = await state();
    return { installedVersion: dependencies.installedVersion, build, result: cache.result, lastSuccess: cache.lastSuccess };
  }

  // Keep the worker's completed check and cooldown even when local storage is temporarily unavailable.
  async function save(cache: UpdateCache): Promise<void> {
    await dependencies.writeCache({ ...cache }).catch((error: unknown) => console.warn('无法保存更新检查记录', error));
  }

  async function refresh(): Promise<UpdateSnapshot> {
    const { build, cache } = await state();
    const previous = cache.result;
    if (previous && recent(Date.parse(previous.checkedAt), previous.status === 'error' ? 15_000 : 60_000)) return read();
    cache.result = await (dependencies.check ?? checkForUpdates)({ installedVersion: dependencies.installedVersion, build, now });
    if (cache.result.status !== 'error') cache.lastSuccess = cache.result;
    await save(cache);
    return read();
  }

  function checkOnPopup(isPopupOpen: () => boolean | Promise<boolean>): Promise<PopupUpdateSnapshot> {
    return enqueue(async () => {
      const { cache } = await state();
      const hasFreshResult = cache.result && cache.result.status !== 'error' && recent(Date.parse(cache.result.checkedAt), DAY);
      if (!hasFreshResult && !recent(cache.popupAttemptAt, DAY)) {
        cache.popupAttemptAt = now();
        await save(cache);
        await refresh();
      }
      const snapshot = await read();
      const showNotice = snapshot.result?.status === 'available' && !!snapshot.result.candidate
        && !recent(cache.popupNoticeAt, DAY) && await isPopupOpen();
      if (showNotice) {
        cache.popupNoticeAt = now();
        await save(cache);
      }
      return { ...snapshot, showNotice };
    });
  }

  return { read, check: () => enqueue(refresh), checkOnPopup };
}
