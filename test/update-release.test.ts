import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';
import { createBuildInfo } from '../src/features/update-check/build-info';
import { checkForUpdates } from '../src/features/update-check/checker';
import { createUpdateService } from '../src/features/update-check/service';
import { UPDATE_REPOSITORY, releaseDownloadUrl, releasePageUrl, type UpdateSnapshot } from '../src/features/update-check/types';
import { mountUpdateCheck, showPopupUpdateNotice } from '../src/features/update-check/ui';
import { findPreviousTag, formatReleaseNotes } from '../scripts/release-notes.mjs';

const version = '0.4.8';
const released = {
  tag_name: 'v0.4.8', html_url: releasePageUrl(version), draft: false, prerelease: false,
  published_at: '2026-11-25T12:00:00Z', body: '支持 PDF 课件滚动。',
  assets: [{ name: 'chaoxing-edge-toolbox-0.4.8.zip', state: 'uploaded', size: 123, browser_download_url: releaseDownloadUrl(version) }],
};

function check(installedVersion: string, release = released, status = 200) {
  return checkForUpdates({ installedVersion, fetch: async url => {
    assert.equal(url, 'https://api.github.com/repos/tiedan6273-spec/chaoxing-edge-toolbox/releases/latest');
    return Response.json(release, { status });
  } });
}

test('smoke 正式版根据版本号与安装包状态展示，拒绝错仓库与非正式版', async () => {
  assert.equal(UPDATE_REPOSITORY, 'tiedan6273-spec/chaoxing-edge-toolbox');
  const available = await check('0.4.7');
  assert.equal(available.status, 'available');
  assert.deepEqual(available.candidate, { version, downloadable: true, summary: released.body, publishedAt: released.published_at });
  assert.equal((await check(version)).status, 'up-to-date');
  assert.equal((await check('0.4.9')).status, 'local-newer');
  assert.equal((await check(version, released, 404)).status, 'no-release');
  assert.equal((await check(version, { ...released, draft: true })).status, 'no-release');
  assert.equal((await check(version, { ...released, prerelease: true })).status, 'no-release');
  assert.equal((await check(version, { ...released, html_url: 'https://example.com' })).status, 'error');
  assert.equal((await check(version, { ...released, tag_name: 'v0.4.8-beta' })).status, 'error');
  assert.equal((await check(version, { ...released, published_at: 'yesterday' })).status, 'error');
  assert.equal((await check(version, { ...released, published_at: '2026-02-31T00:00:00Z' })).status, 'error');
  for (const assets of [[], [{ ...released.assets[0], state: 'open' }], [{ ...released.assets[0], browser_download_url: 'https://example.com' }]]) {
    const result = await check('0.4.7', { ...released, assets });
    assert.equal(result.status, 'available');
    assert.equal(result.candidate?.downloadable, false);
  }
});

test('构建来源区分指定仓库的正式标签与 main 构建', () => {
  const env = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: UPDATE_REPOSITORY, GITHUB_REF: 'refs/tags/v0.4.8',
    GITHUB_SHA: 'a'.repeat(40), TOOLBOX_BUILD_COMMIT: 'b'.repeat(40) };
  assert.deepEqual(createBuildInfo(version, env), { version, source: 'github-release', commit: env.TOOLBOX_BUILD_COMMIT });
  assert.equal(createBuildInfo(version, { ...env, GITHUB_REF: 'refs/heads/main' }).source, 'github-actions');
  assert.equal(createBuildInfo('0.4.7', env).source, 'local');
  assert.equal(createBuildInfo(version, { ...env, GITHUB_REPOSITORY: 'other/fork' }).source, 'local');
  const uppercase = 'A1'.repeat(20);
  for (const ref of ['refs/heads/main', 'refs/tags/v0.4.8']) {
    assert.deepEqual(createBuildInfo(version, { ...env, GITHUB_REF: ref, TOOLBOX_BUILD_COMMIT: 'invalid' }), { version, source: 'local' });
    assert.deepEqual(createBuildInfo(version, { ...env, GITHUB_REF: ref, TOOLBOX_BUILD_COMMIT: undefined, GITHUB_SHA: undefined }), { version, source: 'local' });
  }
  assert.deepEqual(createBuildInfo(version, { ...env, TOOLBOX_BUILD_COMMIT: undefined, GITHUB_SHA: uppercase }),
    { version, source: 'github-release', commit: uppercase.toLowerCase() });
});

test('设置页按版本和构建来源显示安装包，弹窗在缺包时提供发布说明', async t => {
  const dom = new JSDOM('<main></main><aside hidden></aside>');
  t.after(() => dom.window.close());
  const panel = dom.window.document.querySelector('main')!;
  const notice = dom.window.document.querySelector('aside')!;
  const result = await check('0.4.7');
  const candidate = result.candidate!;
  let snapshot: UpdateSnapshot = { installedVersion: '0.4.7', build: { version: '0.4.7', source: 'local' }, result };
  const read = async () => snapshot;
  const dispose = mountUpdateCheck(panel, { readSnapshot: read, checkSnapshot: read });
  t.after(dispose);
  await Promise.resolve();
  const button = panel.querySelector<HTMLButtonElement>('button')!;
  const download = panel.querySelector<HTMLAnchorElement>('.update-download')!;
  const notes = panel.querySelector<HTMLAnchorElement>('.update-release-notes')!;
  for (const [status, source, downloadable, visible] of [
    ['available', 'github-release', true, true],
    ['available', 'local', false, false],
    ['up-to-date', 'github-actions', true, true],
    ['up-to-date', 'github-release', true, false],
    ['up-to-date', 'local', false, false],
    ['local-newer', 'local', true, false],
  ] as const) {
    snapshot = { ...snapshot, build: { version, source }, result: { ...result, status, candidate: { ...candidate, downloadable } } };
    button.click();
    await Promise.resolve();
    assert.equal(download.hidden, !visible);
    assert.equal(download.getAttribute('href'), visible ? releaseDownloadUrl(version) : null);
    assert.equal(notes.href, releasePageUrl(version));
    assert.equal(notes.closest('[hidden]'), null);
  }

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'chrome');
  Object.defineProperty(globalThis, 'chrome', { configurable: true, value: { runtime: {
    sendMessage: async () => ({ ok: true, value: { ...snapshot, showNotice: true } }),
  } } });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'chrome', previous); else Reflect.deleteProperty(globalThis, 'chrome'); });
  for (const downloadable of [true, false]) {
    snapshot.result = { ...result, candidate: { ...candidate, downloadable } };
    await showPopupUpdateNotice(notice);
    const link = notice.querySelector('a')!;
    assert.equal(link.href, downloadable ? releaseDownloadUrl(version) : releasePageUrl(version));
    assert.equal(link.textContent, downloadable ? '下载安装包' : '查看发布说明');
    assert.equal(notice.hidden, false);
  }
});

test('弹窗限频跨后台重启，关闭的弹窗保留当天提醒机会', async () => {
  const day = 86_400_000;
  let clock = Date.parse('2026-11-27T00:00:00Z');
  let fetches = 0;
  let cache: unknown;
  const create = () => createUpdateService({
    installedVersion: '0.4.7', now: () => clock,
    readBuildInfo: async () => undefined, readCache: async () => cache,
    writeCache: async value => { cache = structuredClone(value); },
    check: options => {
      fetches++;
      return checkForUpdates({ ...options, fetch: async () => Response.json(released) });
    },
  });
  let service = create();
  await service.check();
  clock += 120_000;
  const closed = await service.checkOnPopup(() => false);
  assert.equal(closed.showNotice, false);
  assert.equal(fetches, 1);
  service = create();
  const concurrent = await Promise.all([service.checkOnPopup(() => true), service.checkOnPopup(() => true)]);
  assert.deepEqual(concurrent.map(result => result.showNotice), [true, false]);
  clock += day - 120_000 - 1;
  assert.equal((await service.checkOnPopup(() => true)).showNotice, false);
  assert.equal(fetches, 1);
  clock++;
  const [afterDay] = await Promise.all([service.checkOnPopup(() => false), service.check()]);
  assert.equal(afterDay.showNotice, false);
  assert.equal(fetches, 2);
  clock += 120_000;
  assert.equal((await create().checkOnPopup(async () => true)).showNotice, true);
  assert.equal(fetches, 2);
  clock -= day * 2;
  assert.equal((await create().checkOnPopup(() => true)).showNotice, true);
  assert.equal(fetches, 3);
});

test('发布说明选取可达的上一正式版并按提交类型分组', t => {
  const artifacts = fileURLToPath(new URL('../artifacts/', import.meta.url));
  mkdirSync(artifacts, { recursive: true });
  const cwd = mkdtempSync(join(artifacts, 'release-notes-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
  git('init', '-b', 'main');
  git('commit', '--allow-empty', '-m', 'initial');
  git('tag', 'v0.4.7');
  git('switch', '-c', 'other');
  git('commit', '--allow-empty', '-m', 'parallel');
  git('tag', 'v0.4.7.1');
  git('switch', 'main');
  git('commit', '--allow-empty', '-m', 'feat(reader): 课件滚动');
  git('tag', 'v0.4.8-beta');
  git('tag', 'v0.4.8');
  assert.equal(findPreviousTag('v0.4.7', cwd), undefined);
  assert.equal(findPreviousTag('v0.4.8', cwd), 'v0.4.7');
  const notes = formatReleaseNotes({ tag: 'v0.4.8', previousTag: 'v0.4.7',
    commits: ['feat(reader): 课件滚动', 'fix!: 选项提取', 'docs: 安装说明'] });
  assert.match(notes, /## 新功能\n\n- 课件滚动/);
  assert.match(notes, /## 问题修复\n\n- 选项提取/);
  assert.match(notes, /## 其他变更\n\n- 安装说明/);
  assert.ok(notes.includes(`https://github.com/${UPDATE_REPOSITORY}/compare/v0.4.7...v0.4.8`));

  git('tag', 'v0.4.8.0');
  assert.equal(findPreviousTag('v0.4.8.0', cwd), 'v0.4.7');
  git('tag', 'v0.4.9');
  git('tag', 'v0.4.10');
  git('tag', 'v0.4.12');
  git('merge', '--no-ff', 'other', '-m', 'exclude-this-merge');
  git('tag', 'v0.4.11');
  assert.equal(findPreviousTag('v0.4.11', cwd), 'v0.4.10');
  const script = fileURLToPath(new URL('../scripts/release-notes.mjs', import.meta.url));
  const out = join(cwd, 'notes', 'nested', 'release.md');
  execFileSync(process.execPath, [script, '--tag', 'v0.4.11', '--out', out], { cwd });
  const generated = readFileSync(out, 'utf8');
  assert.match(generated, /parallel/);
  assert.doesNotMatch(generated, /exclude-this-merge/);
});
