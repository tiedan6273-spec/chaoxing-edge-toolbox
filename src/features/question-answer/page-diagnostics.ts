import { getPlatform } from '../../shared/sites';
import { pageToolsTitle, readPageContext } from '../../platform/page-context';
import { diagnose } from '../activity/diagnostics';
import { hasAnswerContent } from './export';
import type { QuestionAnswerState } from './types';

const connections = { connected: '上次识别已响应', disconnected: '连接中断，请重新识别', changed: '页面已变化', unavailable: '识别失败' };
const scenes = { 'chapter-test': '章节测验', homework: '作业', exam: '考试', unsupported: '未识别' };

/** Only fixed labels, counts and the installed version may enter the clipboard. */
export function pageDiagnosticText(state: QuestionAnswerState, doc: Document): string {
  const site = getPlatform(doc.location.href)?.id;
  const platform = site === 'chaoxing' ? '学习通' : site === 'zjooc' ? '浙学' : '未知平台';
  const scene = !state.previewStale && state.papers?.length
    ? [...new Set(state.papers.map(paper => scenes[paper.scene]))].join('、') : pageToolsTitle(readPageContext(doc));
  const ai = state.sources?.ai;
  const model = state.sourcesError ? '配置读取失败' : !ai ? '待检查' : !ai.enabled ? '已停用'
    : !ai.configured ? '未配置' : !ai.authorized ? '缺少域名授权' : '已配置并授权';
  const diagnosis = diagnose(state.reviewError || state.message, state.phase === 'error');
  const connection = state.previewing || state.phase === 'scanning' ? '识别中'
    : state.connection ? connections[state.connection] : '尚未识别';
  const readable = state.rows.filter(row => row.readable && hasAnswerContent(row.currentAnswer)).length;
  let version = '未知';
  try { version = chrome.runtime.getManifest().version; } catch { /* Extension reloaded. */ }
  return [
    `学习工具箱 ${version} · ${platform} · ${scene}`,
    `页面连接 · ${connection}`,
    `${state.previewStale ? '上次页面' : '当前列表'} · ${state.rows.length} 题，可读答案 ${readable} 题，只读 ${state.rows.filter(row => row.readOnly).length} 题`,
    `AI 模型 · ${model}`,
    ...(diagnosis ? [`提示 · ${diagnosis.title}（${diagnosis.code}）`] : []),
  ].join('\n');
}

export function createPageDiagnostics(signal: AbortSignal) {
  const element = document.createElement('details');
  element.className = 'answer-configuration';
  const heading = document.createElement('summary');
  heading.textContent = '页面诊断';
  const content = document.createElement('div');
  content.className = 'answer-configuration-content';
  const preview = document.createElement('div');
  preview.className = 'answer-diagnostic-text';
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'button';
  copy.textContent = '复制脱敏诊断';
  const feedback = document.createElement('span');
  feedback.setAttribute('role', 'status');
  content.append(preview, copy, feedback);
  element.append(heading, content);
  let latest: QuestionAnswerState | undefined;
  const refresh = () => {
    if (!latest || !element.open) return;
    const text = pageDiagnosticText(latest, element.ownerDocument);
    if (text !== preview.textContent) { preview.textContent = text; feedback.textContent = ''; }
  };
  element.addEventListener('toggle', refresh, { signal });
  copy.addEventListener('click', async () => {
    refresh();
    try {
      await navigator.clipboard.writeText(preview.textContent ?? '');
      feedback.textContent = '已复制上方诊断信息';
    } catch { feedback.textContent = '请选中上方文字手动复制'; }
  }, { signal });
  return { element, update(state: QuestionAnswerState) { latest = state; refresh(); } };
}
