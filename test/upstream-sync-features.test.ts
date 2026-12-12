import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { findPdfReader, installPdfReaderBridge, isPdfCoursewareUrl, isPdfReaderUrl,
  scrollPdfDocumentToBottom, scrollPdfReaderToBottom } from '../src/features/chapter-study/pdf-reader';
import { runStudyTask } from '../src/features/chapter-study/jobs';
import { StudyTaskScope } from '../src/features/chapter-study/task-scope';
import { defaultStudyPreferences } from '../src/features/chapter-study/types';
import { inspectQuestionPage } from '../src/features/question-answer/adapters/chaoxing';
import { readZjoocReviewedQuestions } from '../src/features/question-answer/adapters/zjooc';
import { parseExchangePack, sanitizeBankEntry, serializeBankPack } from '../src/features/answer-exchange/protocol';
import { EXCHANGE_MAX_ITEMS, EXCHANGE_MAX_LENGTH } from '../src/features/answer-exchange/types';
import { defaultAnswerPacing, normalizeAnswerPacing, validateAnswerPacing } from '../src/features/answer-pacing/types';
import { extractQuestions } from '../src/features/question-extract/extract';
import { normalizeAnswer } from '../src/features/question-answer/normalize';
import { createQuestionAnswerController } from '../src/features/question-answer/controller';
import type { QuestionSnapshot } from '../src/features/question-answer/types';

const parentUrl = 'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html';
const readerUrl = 'https://pan.chaoxing.com/mooc-ans/screen/v2/file_preview?id=paper';
const reviewHtml = readFileSync(new URL('./fixtures/zjooc-review.html', import.meta.url), 'utf8');

test('smoke PDF reader waits for content and scrolls the overflowing ancestor through lazy growth', async () => {
  assert.equal(isPdfCoursewareUrl(parentUrl), true);
  assert.equal(isPdfReaderUrl(readerUrl), true);
  assert.equal(isPdfReaderUrl('https://pan.chaoxing.com/screen/file/book'), true);
  assert.equal(isPdfReaderUrl('https://pan.chaoxing.com/screen/filelist'), false);
  assert.equal(isPdfReaderUrl('https://chaoxing.com.example/screen/file/book'), false);
  const dom = new JSDOM(`<div class="fileBox"><img></div><section style="overflow-y:auto"><div style="overflow-y:auto" data-document-reader>
    <div style="display:none"><canvas></canvas></div><canvas width="0"></canvas><div class="page"></div><img></div></section>`, { url: readerUrl });
  try {
    const doc = dom.window.document;
    const outer = doc.querySelector('section')!;
    const inner = outer.firstElementChild!;
    let height = 300;
    let top = 0;
    const steps: number[] = [];
    Object.defineProperties(inner, { clientHeight: { value: 100 }, scrollHeight: { value: 100 } });
    Object.defineProperties(outer, {
      clientHeight: { value: 100 }, scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: value => {
        top = value;
        steps.push(value);
        if (value === 200) dom.window.setTimeout(() => {
          height = 420;
          inner.append(doc.createElement('canvas'));
        }, 1400);
      } },
    });
    const image = inner.querySelector('img')!;
    inner.setAttribute('data-total-pages', '2');
    image.setAttribute('data-page-number', '1');
    let loaded = false;
    Object.defineProperties(image, { complete: { get: () => loaded }, naturalWidth: { value: 200 } });
    const pending = scrollPdfDocumentToBottom(doc, new AbortController().signal);
    assert.deepEqual(steps, []);
    loaded = true;
    await pending;
    assert.deepEqual(steps, [80, 160, 200, 280, 320]);
    const stop = new AbortController();
    const cancelled = scrollPdfDocumentToBottom(doc, stop.signal);
    stop.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
  } finally { dom.window.close(); }
});

test('panView bridge only accepts the trusted parent and matches reader source, origin and request id', async () => {
  const dom = new JSDOM(`<iframe id="panView" src="${readerUrl}"></iframe>`, { url: parentUrl });
  try {
    const host = dom.window;
    const frame = findPdfReader(host.document)!;
    const child = frame.contentWindow!;
    const doc = frame.contentDocument!;
    doc.write('<div style="overflow-y:auto" class="pdfViewer"><div class="page"></div></div>');
    doc.close();
    const container = doc.querySelector('div')!;
    Object.defineProperties(container, { scrollHeight: { value: 300 }, clientHeight: { value: 100 } });
    Object.defineProperty(doc.querySelector('.page')!, 'clientHeight', { value: 300 });
    Object.defineProperty(frame, 'contentDocument', { get: () => null });
    const hostOrigin = new URL(parentUrl).origin;
    const childOrigin = 'https://redirected.chaoxing.com';
    const sendToChild = (data: unknown, origin: string, source: Window | null) => child.dispatchEvent(
      new host.MessageEvent('message', { data, origin, source }),
    );
    const replies: string[] = [];
    host.postMessage = (data, origin) => {
      assert.equal(origin, hostOrigin);
      replies.push(data.type);
      host.dispatchEvent(new host.MessageEvent('message', { data, origin: childOrigin, source: child }));
    };
    installPdfReaderBridge(child);
    installPdfReaderBridge(child);
    let attempts = 0;
    child.postMessage = (data, origin) => {
      assert.equal(origin, '*');
      if (++attempts === 1) {
        sendToChild(data, 'https://chaoxing.com.example', host as unknown as Window);
        sendToChild(data, hostOrigin, null);
        assert.deepEqual(replies, []);
        const result = { ...data, type: 'scroll-result', ok: false, error: '伪造结果' };
        for (const [source, forgedOrigin, requestId] of [[child, 'https://bad.example', data.requestId], [null, childOrigin, data.requestId], [child, childOrigin, 'wrong']] as const) {
          for (const type of ['scroll-ack', 'scroll-result']) host.dispatchEvent(new host.MessageEvent('message', { data: { ...result, type, requestId }, origin: forgedOrigin, source }));
        }
      } else sendToChild(data, hostOrigin, host as unknown as Window);
    };
    await scrollPdfReaderToBottom(frame, new AbortController().signal);
    assert.equal(attempts, 2);
    assert.deepEqual(replies, ['scroll-ack', 'scroll-result']);
    assert.equal(container.scrollTop, 200);
  } finally { dom.window.close(); }
});

test('PDF task reports scrolling errors and cancels at the acknowledged origin', async () => {
  const dom = new JSDOM(`<iframe id="panView" src="${readerUrl}"></iframe>`, { url: parentUrl });
  try {
    const host = dom.window;
    const win = host as unknown as Window;
    const frame = findPdfReader(host.document)!;
    const child = frame.contentWindow!;
    Object.defineProperty(frame, 'contentDocument', { get: () => null });
    const replyOrigin = 'https://redirected.chaoxing.com';
    const task = { type: 'courseware' as const, jobId: 'pdf', key: 'pdf', isTaskPoint: true, title: 'PDF' };
    for (const mode of ['failure', 'child-abort', 'cancel-after-ack', 'cancel-before-ack']) {
      const scope = new StudyTaskScope(win, () => true);
      const targets: string[] = [];
      child.postMessage = (data, target) => {
        if (data.type === 'scroll-cancel') { targets.push(String(target)); return; }
        assert.equal(target, '*');
        const reply = (body: object) => host.dispatchEvent(new host.MessageEvent('message', {
          data: { ...data, ...body }, origin: replyOrigin, source: child,
        }));
        if (mode !== 'cancel-before-ack') reply({ type: 'scroll-ack' });
        if (mode === 'failure') reply({ type: 'scroll-result', ok: false, error: '课件渲染失败' });
        else if (mode === 'child-abort') reply({ type: 'scroll-result', ok: false, error: '阅读器已离开', aborted: true });
        else scope.cancel();
      };
      const result = runStudyTask({ owner: win, task }, scope, defaultStudyPreferences);
      if (mode === 'failure') assert.deepEqual(await result, { status: 'attention', message: '课件渲染失败' });
      else await assert.rejects(result, { name: 'AbortError' });
      assert.deepEqual(targets, [mode === 'cancel-before-ack' ? '*' : replyOrigin]);
    }
  } finally { dom.window.close(); }
});

test('exam snapshots and Markdown retain option letters once and include both matching columns', () => {
  const dom = new JSDOM(`<section class="questionLi" id="q1"><h3 class="mark_name">1. 选择颜色<span class="asFlagBtn">标记题目</span></h3>
    <input name="type1" value="0"><div class="answerBg"><span class="saveSingleSelect" data="B">B</span><div class="answer_p">红</div></div>
    <div class="answerBg"><span class="saveSingleSelect" data="D"></span><div class="answer_p">蓝</div></div></section>
    <section class="questionLi" id="q2"><input name="type2" value="11"><h3 class="mark_name">2. 连线</h3>
      <div class="line_wid_half fl"><ul class="firstUlList"><li>秦朝</li></ul></div><div class="line_wid_half fr">咸阳</div></section>`,
    { url: 'https://mooc1.chaoxing.com/exam-ans/exam/test/reVersionTestStartNew' });
  try {
    const [single, line] = inspectQuestionPage(dom.window as unknown as Window).snapshot.questions;
    assert.equal(single.stem, '选择颜色');
    assert.deepEqual(single.options.map(({ label, text }) => [label, text]), [['B', '红'], ['D', '蓝']]);
    const [first, second] = extractQuestions(dom.window.document);
    assert.doesNotMatch(first.markdown, /标记题目/);
    assert.match(first.markdown, /B\.\s*红/);
    assert.match(first.markdown, /D\.\s*蓝/);
    assert.equal(first.markdown.match(/B/g)?.length, 1);
    for (const text of [line.stem, second.markdown]) {
      assert.equal(text.match(/秦朝/g)?.length, 1);
      assert.equal(text.match(/咸阳/g)?.length, 1);
    }
    const judgement: QuestionSnapshot = { ...single, kind: 'judgement',
      options: [{ id: 'true', label: 'A', text: '正确' }, { id: 'false', label: 'B', text: '错误' }] };
    for (const word of ['确定', '对的', '是的', '正确的']) assert.deepEqual(normalizeAnswer(judgement, word), { choices: ['true'] });
    for (const word of ['非', '错的', '不对', '不正确的', '不正确', '不是', '不是的']) assert.deepEqual(normalizeAnswer(judgement, word), { choices: ['false'] });
  } finally { dom.window.close(); }
});

test('per-question pacing defaults to zero while the provider intervals retain their minimum', () => {
  const defaults = defaultAnswerPacing();
  assert.equal(defaults.minimumQuestionMs, 0);
  assert.equal(normalizeAnswerPacing({ minimumQuestionMs: 0 }).minimumQuestionMs, 0);
  assert.equal(normalizeAnswerPacing({ minimumQuestionMs: 3000 }).minimumQuestionMs, 3000);
  validateAnswerPacing(defaults);
  assert.throws(() => validateAnswerPacing({ ...defaults, minimumQuestionMs: -1 }), /0 秒/);
  assert.throws(() => validateAnswerPacing({ ...defaults, bankIntervalMs: 0 }), /1 秒/);
});

test('failed images skip only the unchanged question and preserve a changed answer', async () => {
  for (const changed of [false, true]) {
    const questions: QuestionSnapshot[] = ['first', 'next'].map((key, i) => ({
      key, fingerprint: key, number: String(i + 1), stem: key, kind: 'single', supported: true, images: i ? [] : ['https://mooc1.chaoxing.com/image.png'],
      options: [{ id: 'a', label: 'A', text: '甲' }, { id: 'b', label: 'B', text: '乙' }], fields: [], children: [],
    }));
    const generated: string[] = [];
    let imageFailed = false;
    const controller = createQuestionAnswerController({ isEnabled: () => true,
      getSources: async () => ({ selection: 'ai', bank: { configured: false, authorized: false },
        ai: { enabled: true, configured: true, authorized: true, supportsImages: true } }), saveSource: async () => {},
      generate: async ({ question }) => {
        generated.push(question.key);
        return { source: 'ai', status: 'answer', answer: { choices: ['a'] }, text: '甲' };
      },
      runtime: { scan: async () => [{ frameId: 0, snapshot: { documentKey: 'doc', scopeKey: 'exam', scene: 'exam', questions,
        complete: false, allLoaded: true, canSave: false, canSubmit: false } }], cancel() {},
        page: async (target, command) => {
          if (command.action === 'images') { imageFailed = true; return { ok: false, error: '无法读取本题图片' }; }
          const filled = command.action === 'write';
          return { ok: true, control: { ready: true, version: target.question.key === 'first' && changed && imageFailed ? 'edited' : 'initial',
            hasContent: filled, complete: filled, answer: filled ? { choices: ['a'] } : {} } };
        },
      } });
    try {
      controller.start();
      for (let i = 0; controller.getState().running && i < 200; i++) await new Promise(resolve => setTimeout(resolve, 5));
      const state = controller.getState();
      assert.equal(state.phase, changed ? 'error' : 'complete');
      assert.deepEqual(state.rows.map(row => row.phase), changed ? ['error', 'pending'] : ['needs-review', 'filled']);
      assert.deepEqual(generated, changed ? [] : ['next']);
      assert.match(state.rows[0].message, /图片/);
    } finally { controller.dispose(); }
  }
});

test('reviewed Zjooc full-credit text answers round-trip as a bank pack', () => {
  const dom = new JSDOM(reviewHtml, { url: 'https://www.zjooc.cn/ucenter/student/exam/sample' });
  try {
    const doc = dom.window.document;
    const { entries, total } = readZjoocReviewedQuestions(doc);
    assert.equal(total, 26);
    assert.equal(entries.length, 26);
    assert.equal(entries[0].question.reviewData, undefined);
    assert.deepEqual(entries[0].answer, { choices: ['option-3'] });
    assert.deepEqual(entries[16].answer, { choices: ['option-2'] });
    const pack = parseExchangePack(serializeBankPack(entries));
    assert.equal(pack.mode, 'bank');
    assert.deepEqual(pack.items, entries.map(sanitizeBankEntry));
    assert.throws(() => serializeBankPack(Array(EXCHANGE_MAX_ITEMS + 1).fill(entries[0])));
    const largeEntry = { ...entries[0], question: { ...entries[0].question, stem: '题'.repeat(16000) } };
    const copies = Math.ceil(EXCHANGE_MAX_LENGTH / (16000 * 3));
    assert.ok(serializeBankPack([largeEntry]).length * copies < EXCHANGE_MAX_LENGTH);
    assert.throws(() => serializeBankPack(Array(copies).fill(largeEntry)), /过长/);

    const items = [...doc.querySelectorAll('.questiono-item')];
    for (const item of items.slice(8, 16).concat(items.slice(17))) item.remove();
    items[0].querySelector('.common_test_score')!.nextElementSibling!.textContent = '4';
    items[1].querySelector('.questiono-header h6')!.append(doc.createElement('img'));
    items[2].querySelector('.questiono-header .fr')!.textContent = '0';
    items[2].querySelector('.common_test_score')!.nextElementSibling!.textContent = '0';
    items[3].querySelector('.common_test_myanswer')!.nextElementSibling!.textContent = '?';
    items[4].setAttribute('hidden', '');
    const value = items[5].querySelector('input')!;
    value.setAttribute('value', 'stored-option');
    items[5].querySelector('.common_test_myanswer')!.nextElementSibling!.textContent = 'stored-option';
    items[5].querySelector('.questiono-header .fr')!.textContent = '2';
    items[5].querySelector('.common_test_score')!.textContent = '得分：2分';
    items[5].querySelector('.common_test_html')!.insertAdjacentHTML('beforeend', '<svg></svg>');
    items[5].querySelector('.common_test_score')!.append(doc.createElement('img'));
    items[6].querySelectorAll('input')[0].setAttribute('value', 'B');
    items[6].querySelector('.common_test_myanswer')!.nextElementSibling!.textContent = 'B';
    items[7].querySelector('.el-radio__label')!.append(doc.createElement('mjx-container'));
    items[16].querySelector('.common_test_myanswer')!.nextElementSibling!.textContent = '不是的';
    const filtered = readZjoocReviewedQuestions(doc);
    assert.equal(filtered.total, 8);
    assert.deepEqual(filtered.entries.map(item => item.answer.choices), [['option-1'], ['option-2']]);
    doc.querySelector('main')!.insertAdjacentHTML('beforeend', '<button>提交</button>');
    assert.deepEqual(readZjoocReviewedQuestions(doc), { total: 0, entries: [] });
  } finally { dom.window.close(); }
});
