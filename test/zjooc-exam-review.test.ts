import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {zjoocExamFixture} from './fixtures/zjooc-exam';
import {inspectZjoocQuestionPage} from '../src/features/question-answer/adapters/zjooc';
import {readQuestionControl} from '../src/features/question-answer/adapters/chaoxing';
import {handleAnswerPageCommand} from '../src/features/question-answer/page';
import {readPageContext} from '../src/platform/page-context';
import {createQuestionAnswerController} from '../src/features/question-answer/controller';
import type {QuestionReviewResult} from '../src/features/question-answer/review';

function fixture() {
  const dom=new JSDOM(zjoocExamFixture(),{url:'https://www.zjooc.cn/ucenter/student/paper/qa'});
  return {dom,win:dom.window as unknown as Window};
}

test('editable Zjooc exam cross-checks 25 questions, group declarations, ordinals and terminal control',()=>{
  const {dom,win}=fixture();
  try {
    const page=inspectZjoocQuestionPage(win);
    assert.equal(readPageContext(win.document),'exam');assert.equal(page.snapshot.scene,'exam');
    assert.equal(page.entries.length,25);assert.equal(page.snapshot.complete,false);assert.equal(page.snapshot.allLoaded,true);
    assert.equal(page.entries.filter(e=>e.snapshot.kind==='single').length,15);
    assert.equal(page.entries.filter(e=>e.snapshot.kind==='judgement').length,10);
    assert.equal(page.snapshot.canSave,false);assert.equal(page.snapshot.canSubmit,false);
  }finally{dom.window.close();}
});

test('Element UI uses agreeing aria, outer and inner selected markers when native checked is not serialized',()=>{
  const {dom,win}=fixture();
  try {
    assert.equal(win.document.querySelectorAll('input:checked').length,0);
    const page=inspectZjoocQuestionPage(win);
    for(const entry of page.entries){
      const control=readQuestionControl(win,entry);
      assert.equal(control.ready,true);assert.equal(control.complete,true);assert.equal(control.hasContent,true);
      assert.deepEqual(control.answer,{choices:['option-2']});
    }
  }finally{dom.window.close();}
});

test('partial or contradictory Zjooc paper structures never pass editable whole-paper recognition',()=>{
  const variants:Array<(doc:Document)=>void>=[
    doc=>doc.querySelector('.questiono-item')!.remove(),
    doc=>doc.querySelector('.questiono-item')!.setAttribute('hidden',''),
    doc=>{doc.querySelector('.common-question')!.previousElementSibling!.textContent='1.单选题(共16题)';},
    doc=>{doc.querySelector('.common-question')!.previousElementSibling!.textContent='1.多选题(共15题)';},
    doc=>{doc.querySelectorAll('.questiono-header > b')[1].textContent='1.';},
    doc=>{doc.querySelectorAll('.common-question')[1].previousElementSibling!.textContent='3.判断题(共10题)';},
    doc=>doc.querySelector('main')!.insertAdjacentHTML('beforeend','<div class="el-pagination">1 2</div>'),
    doc=>doc.querySelector('main')!.insertAdjacentHTML('beforeend','<button type="button">下一页</button>'),
    doc=>doc.querySelector('[data-native-action=submit]')!.remove(),
    doc=>doc.querySelector('[data-native-action=submit]')!.insertAdjacentHTML('afterend','<button type="button">提交</button>'),
    doc=>{(doc.querySelector('.el-loading-mask') as HTMLElement).style.display='block';},
    doc=>doc.querySelector('main')!.append(doc.querySelector('.questiono-item')!.cloneNode(true)),
  ];
  for(const mutate of variants){const {dom,win}=fixture();try{mutate(win.document);assert.equal(inspectZjoocQuestionPage(win).snapshot.allLoaded,false);}finally{dom.window.close();}}
});

test('contradictory Element UI markers block writes instead of guessing a selected answer',()=>{
  const {dom,win}=fixture();
  try {
    const label=win.document.querySelector('label.is-checked')!;label.setAttribute('aria-checked','false');
    const page=inspectZjoocQuestionPage(win);const control=readQuestionControl(win,page.entries[0]);
    assert.equal(control.ready,false);assert.match(control.error!,/选项.*状态|控件.*状态/);
  }finally{dom.window.close();}
});

test('a late native input edit changes the version even before the component commits its state',async()=>{
  const {dom,win}=fixture();
  try {
    const page=inspectZjoocQuestionPage(win);const entry=page.entries[0];const before=readQuestionControl(win,entry);
    const command={action:'write' as const,documentKey:page.snapshot.documentKey,scopeKey:page.snapshot.scopeKey,
      key:entry.snapshot.key,fingerprint:entry.snapshot.fingerprint,expectedVersion:before.version,replace:true,answer:{choices:['option-1']}};
    entry.root.querySelector<HTMLInputElement>('input')!.checked=true;
    const live=readQuestionControl(win,inspectZjoocQuestionPage(win).entries[0]);assert.notEqual(live.version,before.version);
    const result=await handleAnswerPageCommand(win,command);assert.equal(result.ok,false);assert.match(result.error!,/已被修改/);
  }finally{dom.window.close();}
});

test('component selections protect existing answers and a confirmed write only clicks the matching option',async()=>{
  const {dom,win}=fixture();let submissions=0;
  try {
    for(const button of win.document.querySelectorAll('button'))button.addEventListener('click',()=>submissions++);
    for(const label of win.document.querySelectorAll<HTMLElement>('label.el-radio'))label.addEventListener('click',()=>{
      const root=label.closest('.questiono-item')!;
      for(const item of root.querySelectorAll('label.el-radio')){
        const selected=item===label;item.classList.toggle('is-checked',selected);item.setAttribute('aria-checked',String(selected));
        item.querySelector('.el-radio__input')!.classList.toggle('is-checked',selected);item.querySelector<HTMLInputElement>('input')!.checked=selected;
      }
    });
    const page=inspectZjoocQuestionPage(win);const entry=page.entries[0];
    const command={action:'write' as const,documentKey:page.snapshot.documentKey,scopeKey:page.snapshot.scopeKey,key:entry.snapshot.key,
      fingerprint:entry.snapshot.fingerprint,expectedVersion:readQuestionControl(win,entry).version,replace:false,answer:{choices:['option-1']}};
    assert.equal((await handleAnswerPageCommand(win,command)).ok,false);
    assert.deepEqual(readQuestionControl(win,inspectZjoocQuestionPage(win).entries[0]).answer,{choices:['option-2']});
    const written=await handleAnswerPageCommand(win,{...command,replace:true});assert.equal(written.ok,true);
    assert.deepEqual(written.control?.answer,{choices:['option-1']});assert.equal(submissions,0);
  }finally{dom.window.close();}
});

test('a native mirror edit during review discards late findings even when component text has not changed',async()=>{
  const {dom,win}=fixture();let release:((result:QuestionReviewResult)=>void)|undefined;let result:QuestionReviewResult|undefined;let writes=0;
  const controller=createQuestionAnswerController({isEnabled:()=>true,
    getSources:async()=>({selection:'ai',bank:{configured:false,authorized:false},ai:{enabled:true,configured:true,authorized:true,supportsImages:true}}),saveSource:async()=>{},
    generate:async()=>{throw new Error('unexpected');},
    review:async request=>{result={batchId:request.batchId,items:request.items.map(item=>({questionId:item.questionId,status:'pass'}))};return new Promise<QuestionReviewResult>(resolve=>{release=resolve;});},
    runtime:{scan:async()=>[{frameId:0,snapshot:inspectZjoocQuestionPage(win).snapshot}],
      page:async(_,command)=>{if(command.action==='write')writes++;return handleAnswerPageCommand(win,command);},cancel(){}},
  });
  const until=async(check:()=>boolean)=>{for(let i=0;i<1000;i++){if(check())return;await new Promise(resolve=>setTimeout(resolve,2));}throw new Error('timed out');};
  try {
    controller.reviewAnswers!();await until(()=>Boolean(release));
    win.document.querySelector<HTMLInputElement>('input')!.checked=true;release!(result!);
    await until(()=>!controller.getState().running);
    assert.match(controller.getState().reviewError!,/答案已变化/);assert.equal(controller.getState().reviewAvailable,false);
    assert.equal(writes,0);assert.ok(controller.getState().rows.every(row=>!row.review));
  }finally{controller.dispose();dom.window.close();}
});
