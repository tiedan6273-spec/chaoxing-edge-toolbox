import { mountLocalBankManager } from '../features/local-question-bank/manager-ui';
import { mountSavedQuestions } from '../features/saved-questions/ui';
import { mountApiSettings } from '../features/api-settings/ui';
import { mountConfigBackup } from '../features/config-backup/ui';
import { mountUpdateCheck } from '../features/update-check/ui';
import { mountActivitySettings } from '../features/activity/ui';
import { mountQuestionBankSettings } from '../features/question-bank/ui';
const get=(id:string)=>document.getElementById(id)!;
const live=new Map<string,Array<()=>void>>();
const sections=['library','notes','models','version'];
function show(){
  const target=location.hash.slice(1); const selected=sections.includes(target)?target:'library';
  for(const name of sections) { get(name).hidden=name!==selected; const link=document.querySelector('a[href="#'+name+'"]')!;
    if(name===selected)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current'); }
  if(live.has(selected))return;
  if(selected==='library') live.set(selected,[mountLocalBankManager(get('local-bank'))]);
  if(selected==='notes') live.set(selected,[mountSavedQuestions(get('saved'),true)]);
  if(selected==='models') {
    let api=mountApiSettings(get('api'),true), bank=mountQuestionBankSettings(get('bank-api'));
    const refresh=()=>{api();bank();api=mountApiSettings(get('api'),true);bank=mountQuestionBankSettings(get('bank-api'));};
    live.set(selected,[()=>api(),()=>bank(),mountActivitySettings(get('activity'),get('usage')),mountConfigBackup(get('backup'),refresh)]);
  }
  if(selected==='version') live.set(selected,[mountUpdateCheck(get('updates'))]);
}
window.addEventListener('hashchange',show); window.addEventListener('unload',()=>{for(const list of live.values())for(const f of list) f();},{once:true});
get('build').textContent=chrome.runtime.getManifest().version_name??chrome.runtime.getManifest().version;
show();
