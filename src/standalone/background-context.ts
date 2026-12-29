// Standalone replacement for the historical tab/public background helper.
// Even a granted provider host permission must not cause tab inspection or messaging.
export const privateStorageReady = chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});

export function isStandaloneOptionsSender(sender:chrome.runtime.MessageSender):boolean {
  return sender.id===chrome.runtime.id && sender.url?.split(/[?#]/,1)[0]===chrome.runtime.getURL('options/index.html')
    && (sender.frameId===undefined || sender.frameId===0);
}

export async function broadcastPublic(message:Record<string,unknown>):Promise<void> {
  await chrome.runtime.sendMessage(message).catch(()=>undefined);
}
