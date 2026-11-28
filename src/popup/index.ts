// Licensed under GPLv3. See NOTICE for the Section 7(b) attribution terms.
import { mountToolboxLauncher } from '../features/floating-toolbox/launcher-ui';
import { showPopupUpdateNotice } from '../features/update-check/ui';

const dispose = mountToolboxLauncher(document.body);
void showPopupUpdateNotice(document.querySelector<HTMLElement>('#update-notice')!)
  .catch((error: unknown) => console.warn('无法检查弹窗更新提醒', error));
window.addEventListener('unload', dispose, { once: true });
