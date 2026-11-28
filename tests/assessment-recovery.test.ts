import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readPageContext } from '../src/platform/page-context';
import { inspectQuestionPage as inspectChaoxing, readQuestionControl } from '../src/features/question-answer/adapters/chaoxing';
import { handleAnswerPageCommand } from '../src/features/question-answer/page';
import { isStudySession } from '../src/features/chapter-study/protocol';
import type { AnswerPageCommand } from '../src/features/question-answer/types';
import { inspectZjoocQuestionPage } from '../src/features/question-answer/adapters/zjooc';
import { createStudyController } from '../src/features/chapter-study/controller';
import { defaultStudyPreferences, type StudyRuntime, type StudySession, type StudyTaskOutcome } from '../src/features/chapter-study/types';

// Constructed compatibility/regression pages; these are not live exam validation.
test('Chaoxing form-backed exam is recognized by both shell and answer adapter', () => {
  const dom = new JSDOM('<form id="submitForm" action="/exam/test/save"><div class="questionLi"></div></form>', { url: 'https://mooc1.chaoxing.com/paper/view' });
  try {
    assert.equal(readPageContext(dom.window.document), 'exam');
    assert.equal(inspectChaoxing(dom.window as unknown as Window).snapshot.scene, 'exam');
  } finally { dom.window.close(); }
});

const zjoocPaper = `<main class="exam-paper"><h1 class="exam-title">模拟考试</h1><section class="question-item" data-question-id="q1">
  <h3 class="question-title">1 + 1 等于多少？</h3><label><input type="radio" name="q1" value="a">A. 2</label>
  <label><input type="radio" name="q1" value="b">B. 3</label></section></main>`;
test('Zjooc editable paper on an unrecognized student route enables the same exam workspace and parser', () => {
  const dom = new JSDOM(zjoocPaper, { url: 'https://www.zjooc.cn/ucenter/student/paper/p1' });
  try {
    assert.equal(readPageContext(dom.window.document), 'exam');
    const page = inspectZjoocQuestionPage(dom.window as unknown as Window);
    assert.equal(page.snapshot.scene, 'exam');
    assert.equal(page.entries.length, 1);
    assert.equal(page.entries[0].snapshot.supported, true);
  } finally { dom.window.close(); }
});

function studyFixture(outcome: StudyTaskOutcome, replaceShell = false, restored?: StudySession, disappears = false) {
  const dom = new JSDOM(`<input id="curCourseId" value="c"><input id="curClazzId" value="g"><input id="curChapterId" value="ch">
    <div id="coursetree"><div id="curch" class="posCatalog_select posCatalog_active"><div class="posCatalog_name">测试章节</div></div></div>
    <iframe id="iframe" info="card"></iframe>`, { url: 'https://mooc1.chaoxing.com/mycourse/studentstudy' });
  let calls = 0;
  let stored = restored;
  const runtime: StudyRuntime = {
    scan: async () => ({ targets: disappears && calls ? [] : [{ frameId: 2, documentKey: `doc-${Math.min(calls, 1)}`, key: 'job:chapter-test', jobId: 'job', type: 'chapter-test', title: '测验', isTaskPoint: true }], cardReady: true, warnings: [] }),
    runTask: async () => { throw new Error('unexpected task'); },
    page: async () => ({ ok: true }), cancel() {}, configure: async () => {},
    readPreferences: async () => defaultStudyPreferences(), writePreferences: async () => {}, subscribePreferences: () => () => {},
    readSession: async () => stored, writeSession: async session => { stored = structuredClone(session); },
  };
  const controller = createStudyController({ document: dom.window.document, isEnabled: () => true, runtime,
    chapterTestHandler: async () => {
      calls++;
      if (calls > 1) return { status: 'attention', message: '重复调用' };
      if (replaceShell) dom.window.document.querySelector('iframe')!.outerHTML = '<iframe id="iframe" info="card"></iframe>';
      return outcome;
    } });
  return { dom, controller, calls: () => calls, stored: () => stored,
    async settled() {
      for (let i = 0; i < 300; i++) {
        if (['paused', 'complete', 'error'].includes(controller.getState().phase)) return;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error(`study did not settle: ${controller.getState().message}`);
    }, close() { controller.dispose(); dom.window.close(); } };
}

for (const replaceShell of [false, true]) test(`saved chapter quiz is not saved again after ${replaceShell ? 'shell' : 'child document'} replacement`, async () => {
  const h = studyFixture({ status: 'acted', message: '已保存、待提交', chapterIncomplete: true }, replaceShell);
  try {
    await h.settled();
    assert.equal(h.calls(), 1);
    assert.equal(h.controller.getState().phase, 'complete');
    assert.equal(h.controller.getState().completed, 0);
    assert.match(h.controller.getState().skipped.join(' '), /已保存、待提交/);
  } finally { h.close(); }
});

test('unconfirmed quiz outcome pauses even when the frame document disappears', async () => {
  const h = studyFixture({ status: 'attention', message: '保存反馈不明确，请核对' });
  try {
    await h.settled();
    assert.equal(h.calls(), 1);
    assert.equal(h.controller.getState().phase, 'paused');
    assert.match(h.controller.getState().message, /保存反馈不明确/);
  } finally { h.close(); }
});

test('saved-but-unsubmitted quiz is retained when replacement no longer exposes the task', async () => {
  const h = studyFixture({ status: 'acted', message: '已保存', chapterIncomplete: true }, true, undefined, true);
  try { await h.settled(); assert.equal(h.calls(), 1); assert.equal(h.controller.getState().phase, 'complete'); assert.equal(h.controller.getState().completed, 0); assert.match(h.controller.getState().skipped.join(' '), /已保存、待提交/); }
  finally { h.close(); }
});

test('saved quiz ledger survives controller recreation; uncertain entries require a deliberate retry', async () => {
  const first = studyFixture({ status: 'acted', message: '已保存', chapterIncomplete: true });
  await first.settled();
  const saved = structuredClone(first.stored()!);
  first.close();
  assert.equal(isStudySession(saved), true);
  saved.finished = false; saved.visited = [];
  const restored = studyFixture({ status: 'attention', message: '不应调用' }, false, saved);
  try { await restored.settled(); assert.equal(restored.calls(), 0); assert.equal(restored.controller.getState().phase, 'complete'); }
  finally { restored.close(); }
  delete saved.quizzes![0].outcome;
  const uncertain = studyFixture({ status: 'acted', message: '已保存', chapterIncomplete: true }, false, saved);
  try {
    await uncertain.settled(); assert.equal(uncertain.calls(), 0); assert.equal(uncertain.controller.getState().phase, 'paused');
    uncertain.controller.start();
    for (let i = 0; i < 150 && !uncertain.calls(); i++) await new Promise(resolve => setTimeout(resolve, 5));
    await uncertain.settled(); assert.equal(uncertain.calls(), 1); assert.equal(uncertain.controller.getState().phase, 'complete');
  } finally { uncertain.close(); }
});

test('DOM fallback excludes hidden papers, teacher pages, and unrelated hosts/content', () => {
  for (const [html, url] of [
    [zjoocPaper.replace('<main ', '<main hidden '), 'https://www.zjooc.cn/ucenter/student/paper/p1'],
    [zjoocPaper, 'https://www.zjooc.cn/ucenter/teacher/paper/p1'],
    [zjoocPaper, 'https://example.org/ucenter/student/paper/p1'],
    [zjoocPaper.replace('class="exam-paper"', 'class="lesson"'), 'https://www.zjooc.cn/ucenter/student/paper/p1'],
  ]) {
    const dom = new JSDOM(html, { url });
    try { assert.equal(readPageContext(dom.window.document), 'generic'); assert.equal(inspectZjoocQuestionPage(dom.window as unknown as Window).snapshot.scene, 'unsupported'); }
    finally { dom.window.close(); }
  }
});

test('same-origin blank exam frames inherit platform and assessment context', () => {
  for (const platform of ['chaoxing', 'zjooc']) {
    const url = platform === 'chaoxing' ? 'https://mooc1.chaoxing.com/exam/test' : 'https://www.zjooc.cn/ucenter/student/exam/p1';
    const dom = new JSDOM('<iframe></iframe>', { url });
    try {
      const frame = dom.window.document.querySelector('iframe')!.contentWindow!;
      frame.document.body.innerHTML = platform === 'zjooc' ? zjoocPaper : '<div class="questionLi"></div>';
      const inspect = platform === 'chaoxing' ? inspectChaoxing : inspectZjoocQuestionPage;
      assert.equal(inspect(frame as unknown as Window).snapshot.scene, 'exam');
      assert.equal(inspect(frame as unknown as Window).entries.length, 1);
    } finally { dom.window.close(); }
  }
});

test('chapter finish saves unchanged answers once and permits a new save after a manual edit', async () => {
  const dom = new JSDOM(`<div class="testTit_status">待完成</div><div class="TiMu" data-question-id="q1">
    <input type="hidden" name="type1" value="4"><div class="Zy_TItle">1. 简答测试</div><ul><li><textarea>答案</textarea></li></ul>
    </div><button type="button" onclick="noSubmit()">保存</button>`, { url: 'https://mooc1.chaoxing.com/work/quiz?jobid=j' });
  const win = dom.window as unknown as Window;
  (win as Window & { noSubmit(): void }).noSubmit = () => {};
  let saves = 0;
  dom.window.document.querySelector('button')!.onclick = () => { saves++; const p = dom.window.document.createElement('p'); p.setAttribute('role', 'status'); p.textContent = '保存成功'; dom.window.document.body.append(p); };
  const command = (): Extract<AnswerPageCommand, { action: 'finish' }> => {
    const page = inspectChaoxing(win);
    assert.equal(page.snapshot.canSave, true);
    return { action: 'finish', documentKey: page.snapshot.documentKey, scopeKey: page.snapshot.scopeKey, policy: 'save',
      expected: page.entries.map(e => ({ key: e.snapshot.key, fingerprint: e.snapshot.fingerprint, version: readQuestionControl(win, e).version })) };
  };
  try {
    assert.equal((await handleAnswerPageCommand(win, command())).outcome, 'saved');
    assert.equal((await handleAnswerPageCommand(win, command())).outcome, 'saved');
    assert.equal(saves, 1);
    dom.window.document.querySelector('textarea')!.value = '修改后的答案';
    assert.equal((await handleAnswerPageCommand(win, command())).outcome, 'saved');
    assert.equal(saves, 2);
  } finally { dom.window.close(); }
});
