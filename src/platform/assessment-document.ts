import { getDocumentPlatform, getPlatform } from '../shared/sites';
import { assessmentSceneFromUrl, type AssessmentScene } from './assessment-routes';
import { isZjoocReviewDocument } from './zjooc-review';

export const ZJOOC_QUESTION_SELECTOR = '[data-question-id],.question-item,.questiono-item,.subject-item,.exam-question';

function visible(element: Element): boolean {
  if (element.closest('[data-cx-toolbox],#cx-toolbox-root,.edui-editor-iframeholder')) return false;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true' || style?.display === 'none' || style?.visibility === 'hidden') return false;
  }
  return true;
}

/** Shared by the workspace and parser. DOM fallback needs a paper, stem and controls. */
export function assessmentSceneFromDocument(doc: Document): AssessmentScene | undefined {
  const platform = doc.defaultView && getDocumentPlatform(doc.defaultView)?.id;
  if (!platform) return undefined;
  const route = assessmentSceneFromUrl(doc.URL);
  if (route) return route;
  if (platform === 'chaoxing') {
    for (const form of doc.querySelectorAll<HTMLFormElement>('form#submitForm,form#submitTest')) {
      if (!visible(form) || getPlatform(form.action)?.id !== platform) continue;
      const action = assessmentSceneFromUrl(form.action);
      if (action) return action;
    }
    if ([...doc.querySelectorAll('#fanyaMarking .questionLi,#submitForm input[name="workAnswerId"]')].some(visible)) return 'homework';
    return undefined;
  }
  const url = new URL(doc.URL);
  const path = url.hash.startsWith('#/') ? url.hash.slice(1).split('?')[0] : url.pathname;
  if (!['about:blank', 'about:srcdoc'].includes(doc.URL) && !/^\/ucenter\/student\//i.test(path)) return undefined;
  if (isZjoocReviewDocument(doc)) return 'exam';
  for (const paper of doc.querySelectorAll('main.common_look,.exam-paper,.exam-content')) {
    if (!visible(paper)) continue;
    for (const question of paper.querySelectorAll(ZJOOC_QUESTION_SELECTOR)) {
      const stem = question.querySelector('[data-question-stem],.question-stem,.question-title,.subject-title,.topic-title,.questiono-header h6');
      const control = question.querySelector('input[type=radio],input[type=checkbox],textarea,input[type=text],[role=radio],[role=checkbox]');
      if (visible(question) && stem?.textContent?.trim() && visible(stem) && control && visible(control)) return 'exam';
    }
  }
  return undefined;
}

/** Only accessible parents on the same platform supply an embedded paper's route. */
export function assessmentDocumentContext(win: Window): { scene?: AssessmentScene; href: string; documents: Document[] } {
  const documents = [win.document];
  const platform = getDocumentPlatform(win)?.id;
  let current = win;
  let scene = assessmentSceneFromDocument(win.document);
  let href = win.document.URL;
  for (let depth = 0; platform && depth < 3; depth++) {
    try {
      const parent = current.parent;
      if (parent === current || getDocumentPlatform(parent)?.id !== platform) break;
      const parentDocument = parent.document;
      documents.push(parentDocument);
      if (!scene) {
        const inherited = assessmentSceneFromDocument(parentDocument);
        if (inherited) { scene = inherited; href = parentDocument.URL; }
      }
      current = parent;
    } catch { break; }
  }
  return { scene, href, documents };
}
