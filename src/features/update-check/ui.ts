import { checkPopupUpdateSnapshot, checkUpdateSnapshot, readUpdateSnapshot } from './client';
import { releaseDownloadUrl, releasePageUrl, type UpdateResult, type UpdateSnapshot } from './types';

export interface UpdateCheckClient {
  readSnapshot(): Promise<UpdateSnapshot>;
  checkSnapshot(): Promise<UpdateSnapshot>;
}

const defaultClient: UpdateCheckClient = {
  readSnapshot: readUpdateSnapshot,
  checkSnapshot: checkUpdateSnapshot,
};

const statusLabels: Record<UpdateResult['status'], string> = {
  available: '发现新版本',
  'up-to-date': '已是最新版本',
  'local-newer': '当前版本较新',
  'no-release': '暂无正式版',
  error: '检查失败',
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '时间未知';
}

export function mountUpdateCheck(root: HTMLElement, client: UpdateCheckClient = defaultClient): () => void {
  root.innerHTML = `<button type="button" class="secondary update-check-button" aria-controls="update-check-details">检查更新</button>
    <details class="update-details" id="update-check-details" hidden>
      <summary><span class="update-summary">版本与更新</span><span class="update-checked-at"></span></summary>
      <div class="update-content">
        <p class="update-current"></p>
        <p class="update-source"></p>
        <p class="update-message" role="status" aria-live="polite" aria-atomic="true"></p>
        <div class="update-candidate" hidden><p class="update-candidate-version"></p><p class="update-candidate-summary"></p></div>
        <p class="update-history" hidden></p>
        <div class="update-release-links" hidden>
          <a class="secondary update-download" target="_blank" rel="noopener noreferrer">下载安装包</a>
          <a class="update-release-notes" target="_blank" rel="noopener noreferrer">查看发布说明</a>
        </div>
        <details class="update-install"><summary>如何安装更新</summary><ol>
          <li>0.4.x 首次迁移到独立学习版时，解压至新的固定目录并单独加载；不要覆盖或卸载原版。旧版可先导出个人资料备份。</li>
          <li>独立学习版后续更新请按对应发布说明更新同一安装路径，在 <code>edge://extensions</code> 重新加载。</li>
        </ol></details>
      </div>
    </details>`;
  const button = root.querySelector<HTMLButtonElement>('.update-check-button')!;
  const details = root.querySelector<HTMLDetailsElement>('.update-details')!;
  const summary = root.querySelector<HTMLElement>('.update-summary')!;
  const checkedAt = root.querySelector<HTMLElement>('.update-checked-at')!;
  const current = root.querySelector<HTMLElement>('.update-current')!;
  const source = root.querySelector<HTMLElement>('.update-source')!;
  const message = root.querySelector<HTMLElement>('.update-message')!;
  const candidateBlock = root.querySelector<HTMLElement>('.update-candidate')!;
  const candidateVersion = root.querySelector<HTMLElement>('.update-candidate-version')!;
  const candidateSummary = root.querySelector<HTMLElement>('.update-candidate-summary')!;
  const links = root.querySelector<HTMLElement>('.update-release-links')!;
  const notes = root.querySelector<HTMLAnchorElement>('.update-release-notes')!;
  const history = root.querySelector<HTMLElement>('.update-history')!;
  const download = root.querySelector<HTMLAnchorElement>('.update-download')!;
  let snapshot: UpdateSnapshot | undefined;
  let disposed = false;
  let busy = false;
  let operation = 0;

  function hideCandidate(): void {
    candidateBlock.hidden = true;
    links.hidden = true;
    download.removeAttribute('href');
    notes.removeAttribute('href');
    history.hidden = true;
  }

  function render(next: UpdateSnapshot): void {
    snapshot = next;
    details.hidden = false;
    current.textContent = `当前安装 v${next.installedVersion}`;
    const commit = next.build.commit?.slice(0, 7);
    const sources = { 'github-release': 'GitHub 正式版', 'github-actions': 'GitHub Actions 测试包', local: '本地测试包' };
    const revision = commit ? `${next.build.dirty ? '基于' : '提交'} ${commit}` : '未记录提交号';
    source.textContent = [sources[next.build.source], revision, ...(next.build.dirty ? ['含本地修改'] : [])].join(' · ');
    source.title = next.build.commit ?? '';
    const result = next.result;
    summary.textContent = result ? statusLabels[result.status] : '版本与更新';
    checkedAt.textContent = result ? `检查于 ${formatDate(result.checkedAt)}` : '尚未检查';
    message.textContent = result?.message ?? '点击“检查更新”查询正式版。';
    message.dataset.kind = result?.status === 'error' ? 'error' : 'info';
    hideCandidate();
    if (result?.status === 'error' && next.lastSuccess) {
      history.textContent = `上次成功检查：${formatDate(next.lastSuccess.checkedAt)}（历史记录）`;
      history.hidden = false;
    }
    const candidate = result?.candidate;
    if (!candidate || result.status === 'error') return;
    candidateBlock.hidden = false;
    candidateVersion.textContent = `v${candidate.version} · 发布于 ${formatDate(candidate.publishedAt)}`;
    candidateSummary.textContent = candidate.summary;
    links.hidden = false;
    notes.href = releasePageUrl(candidate.version);
    const canDownload = candidate.downloadable && (result.status === 'available'
      || (result.status === 'up-to-date' && next.build.source !== 'github-release'));
    download.hidden = !canDownload;
    if (canDownload) download.href = releaseDownloadUrl(candidate.version);
  }

  function showError(error: unknown): void {
    details.hidden = false;
    summary.textContent = '检查失败';
    checkedAt.textContent = '';
    message.textContent = error instanceof Error ? error.message : '无法获取更新信息，请稍后重试。';
    message.dataset.kind = 'error';
    hideCandidate();
    const previous = snapshot?.result?.status !== 'error' ? snapshot?.result : snapshot?.lastSuccess;
    if (previous) {
      history.textContent = `上次成功检查：${formatDate(previous.checkedAt)}（历史记录）`;
      history.hidden = false;
    }
  }

  async function check(): Promise<void> {
    if (disposed || busy) return;
    busy = true;
    const revision = ++operation;
    button.disabled = true;
    button.textContent = '正在检查…';
    details.hidden = false;
    details.open = true;
    details.setAttribute('aria-busy', 'true');
    summary.textContent = '正在检查';
    checkedAt.textContent = '';
    message.textContent = '正在查询最新正式版…';
    message.dataset.kind = 'info';
    hideCandidate();
    try {
      const next = await client.checkSnapshot();
      if (!disposed && revision === operation) render(next);
    } catch (error) {
      if (!disposed && revision === operation) showError(error);
    } finally {
      if (!disposed && revision === operation) {
        busy = false;
        button.disabled = false;
        button.textContent = '检查更新';
        details.removeAttribute('aria-busy');
      }
    }
  }

  const onClick = (): void => { void check(); };
  button.addEventListener('click', onClick);
  const initialRevision = operation;
  void client.readSnapshot().then((next) => {
    if (!disposed && operation === initialRevision) render(next);
  }).catch((error: unknown) => {
    if (!disposed && operation === initialRevision) showError(error);
  });

  return () => {
    disposed = true;
    operation += 1;
    button.removeEventListener('click', onClick);
  };
}

export async function showPopupUpdateNotice(root: HTMLElement): Promise<void> {
  const { showNotice, result } = await checkPopupUpdateSnapshot();
  const candidate = result?.candidate;
  if (!showNotice || !candidate) return;
  const link = root.ownerDocument.createElement('a');
  link.href = candidate.downloadable ? releaseDownloadUrl(candidate.version) : releasePageUrl(candidate.version);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = candidate.downloadable ? '下载安装包' : '查看发布说明';
  root.replaceChildren(`发现新版本 v${candidate.version}`, link);
  root.hidden = false;
}
