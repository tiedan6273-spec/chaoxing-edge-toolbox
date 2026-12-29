import type { BackgroundRoutes } from '../core/background-context';
import { privateStorageReady, isStandaloneOptionsSender } from './background-context';
import { apiSettingsRoutes } from '../features/api-settings/background';
import { configBackupRoutes } from '../features/config-backup/background';
import { localQuestionBankRoutes } from '../features/local-question-bank/background';
import { activityRoutes } from '../features/activity/background';
import { updateCheckRoutes } from '../features/update-check/background';
import { questionBankRoutes } from '../features/question-bank/background';

// No content script, external message handler, page command or tab operation is registered.
const routes: BackgroundRoutes = Object.create(null);
function allow(source: BackgroundRoutes, prefix:string, names:string[]) { for (const name of names) {
  const key = 'toolbox:' + prefix + ':' + name;
  if (!source[key] || !['options','public'].includes(source[key].access)) throw new Error('Invalid standalone route: ' + key);
  routes[key]=source[key];
} }
allow(apiSettingsRoutes,'api',['profiles','profiles-save','test','status']);
allow(configBackupRoutes,'config-backup',['export','restore']);
allow(localQuestionBankRoutes,'local-libraries',['status','entries','import','update','delete','edit','history','undo','backup','restore']);
allow(localQuestionBankRoutes,'saved',['list','save','remove','mastered']);
allow(activityRoutes,'activity',['status','save','identity','reset','clear']);
allow(updateCheckRoutes,'update',['read','check']);
allow(questionBankRoutes,'question-bank',['read','save','clear','status']);
chrome.runtime.onMessage.addListener((message:unknown,sender,reply) => {
  if(!isStandaloneOptionsSender(sender) || !message || typeof message!=='object' || !('type' in message)
    || typeof message.type!=='string' || !Object.hasOwn(routes,message.type)) return;
  const route=routes[message.type];
  void privateStorageReady.then(()=>route.handle(message as Record<string,unknown>,sender)).then(v=>reply({ok:true,value:v}),e=>reply({ok:false,error:e instanceof Error?e.message:'请求失败，请重试。'}));
  return true;
});
