import { isEditorFrame } from '../../shared/sites';
import { assessmentSceneFromUrl } from '../../platform/assessment-routes';

/** Observe question/frame identity, never answer values or editor content changes. */
export function observeQuestionStructure(doc: Document, changed: () => void): () => void {
  const win = doc.defaultView;
  if (!win) return () => {};
  const questions = '.TiMu,.questionLi,.question-item,.questiono-item,.subject-item,.exam-question,[data-question-id]';
  const selector = `${questions},form#form1,form#submitForm,form#submitTest,iframe`;
  let href = doc.URL;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function excluded(element: Element): boolean {
    return Boolean(element.closest('[data-cx-toolbox],#cx-toolbox-root,.edui-editor,.edui-editor-iframeholder'))
      || isEditorFrame(element);
  }
  function relevantFrame(element: HTMLIFrameElement): boolean {
    if (excluded(element)) return false;
    try { if (assessmentSceneFromUrl(new URL(element.getAttribute('src') ?? '', doc.URL).href)
      || element.contentDocument?.querySelector(questions)) return true; }
    catch { /* Cross-origin frames can still be identified by their route. */ }
    // A paper with its own questions need not become stale when a monitoring/widget frame reloads.
    return !doc.querySelector(questions);
  }
  function relevant(node: Node): boolean {
    if (node.nodeType !== 1) return false;
    const element = node as Element;
    const included = (candidate: Element) => !excluded(candidate)
      && (candidate.tagName !== 'IFRAME' || relevantFrame(candidate as HTMLIFrameElement));
    return element.matches(selector) && included(element) || [...element.querySelectorAll(selector)].some(included);
  }
  function schedule(): void {
    if (timer !== undefined) return;
    timer = setTimeout(() => { timer = undefined; changed(); }, 30);
  }
  const observer = new win.MutationObserver(records => {
    if (records.some(record => record.type === 'childList'
      ? [...record.addedNodes, ...record.removedNodes].some(relevant)
      : record.target.nodeType === 1 && relevant(record.target)
        && ((record.attributeName === 'src' && (record.target as Element).tagName === 'IFRAME')
          || (record.attributeName === 'action' && (record.target as Element).matches('form#form1,form#submitForm,form#submitTest'))))) schedule();
  });
  observer.observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: ['src', 'action'] });
  const loaded = (event: Event) => {
    const target = event.target as Node | null;
    if (target?.nodeType === 1 && (target as Element).tagName === 'IFRAME' && relevantFrame(target as HTMLIFrameElement)) schedule();
  };
  doc.addEventListener('load', loaded, true);
  const routeMonitor = setInterval(() => { if (href !== doc.URL) { href = doc.URL; schedule(); } }, 500);
  return () => { observer.disconnect(); doc.removeEventListener('load', loaded, true); clearTimeout(timer); clearInterval(routeMonitor); };
}
