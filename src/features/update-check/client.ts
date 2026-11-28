import { requestExtension } from '../../core/extension-rpc';
import type { PopupUpdateSnapshot, UpdateSnapshot } from './types';

export function readUpdateSnapshot(): Promise<UpdateSnapshot> {
  return requestExtension<UpdateSnapshot>('toolbox:update:read');
}

export function checkUpdateSnapshot(): Promise<UpdateSnapshot> {
  return requestExtension<UpdateSnapshot>('toolbox:update:check');
}

export function checkPopupUpdateSnapshot(): Promise<PopupUpdateSnapshot> {
  return requestExtension<PopupUpdateSnapshot>('toolbox:update:popup');
}
