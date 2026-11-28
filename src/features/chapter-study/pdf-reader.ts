import { isPlatformUrl } from '../../shared/sites';

const channel = 'toolbox:chapter-study:pdf-reader:v1';
const installed = new WeakSet<Window>();
const contentSelector = '.fileBox img,.fileBox canvas,.pdfViewer .page,#viewerContainer .page,#viewerContainer canvas,[data-document-reader] img,[data-document-reader] canvas,[data-document-reader] .page';

export function isPdfCoursewareUrl(url: string): boolean {
  return isPlatformUrl(url, 'chaoxing') && /^\/ananas\/modules\/pdf\//i.test(new URL(url).pathname);
}

export function isPdfReaderUrl(url: string): boolean {
  return isPlatformUrl(url, 'chaoxing') && /^\/(?:mooc-ans\/)?screen\/(?:v2\/)?file(?:[_/]|$)/i.test(new URL(url).pathname);
}

export function findPdfReader(doc: Document): HTMLIFrameElement | undefined {
  const frame = doc.querySelector<HTMLIFrameElement>('iframe#panView');
  if (frame && isPdfReaderUrl(frame.src)) return frame;
  return undefined;
}

function isRenderedContent(element: HTMLElement): boolean {
  if (element.tagName === 'IMG') {
    const image = element as HTMLImageElement;
    if (!image.complete || !image.naturalWidth) return false;
  } else if (element.tagName === 'CANVAS') {
    const canvas = element as HTMLCanvasElement;
    if (!canvas.width || !canvas.height) return false;
  } else if (!element.clientHeight) return false;

  const win = element.ownerDocument.defaultView!;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const style = win.getComputedStyle(node);
    if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true'
      || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
  }
  return true;
}

function scrollContainer(doc: Document, marker: Element): Element | null {
  const root = doc.scrollingElement ?? doc.documentElement;
  let shortContainer: Element | null = null;
  for (let node: Element | null = marker; node && node !== root; node = node.parentElement) {
    if (node.clientHeight && /^(auto|scroll|overlay)$/.test(doc.defaultView!.getComputedStyle(node).overflowY)) {
      if (node.scrollHeight > node.clientHeight) return node;
      shortContainer ??= node;
    }
  }
  return root.scrollHeight > root.clientHeight && root.clientHeight ? root : shortContainer ?? (root.clientHeight ? root : null);
}

export function scrollPdfDocumentToBottom(doc: Document, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const win = doc.defaultView!;
  const initialUrl = doc.URL;
  return new Promise((resolve, reject) => {
    let previousContainer: Element | null = null;
    let previousHeight = -1;
    let stable = 0;
    const finish = (error?: Error) => {
      win.clearInterval(interval);
      win.clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      win.removeEventListener('pagehide', abort);
      if (error) reject(error); else resolve();
    };
    const abort = () => finish(new DOMException('PDF 阅读已取消。', 'AbortError'));
    function step(): void {
      if (doc.URL !== initialUrl) { abort(); return; }
      const marker = Array.from(doc.querySelectorAll<HTMLElement>(contentSelector)).find(isRenderedContent);
      const container = marker && scrollContainer(doc, marker);
      if (!container || !container.scrollHeight) {
        stable = 0;
        return;
      }
      const height = container.scrollHeight;
      const bottom = Math.max(0, height - container.clientHeight);
      const atBottom = container.scrollTop >= bottom - 1;
      if (!atBottom) container.scrollTop = Math.min(bottom, container.scrollTop + Math.max(1, Math.floor(container.clientHeight * 0.8)));
      stable = atBottom && container === previousContainer && height === previousHeight ? stable + 1 : 0;
      previousHeight = height;
      previousContainer = container;
      if (stable === 4) finish();
    }
    const interval = win.setInterval(step, 150);
    const timeout = win.setTimeout(() => finish(new Error('PDF 内容加载或滚动超时。')), 30_000);
    signal.addEventListener('abort', abort, { once: true });
    win.addEventListener('pagehide', abort, { once: true });
    step();
  });
}

export async function scrollPdfReaderToBottom(frame: HTMLIFrameElement, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const child = frame.contentWindow;
  const src = frame.src;
  if (!child || !isPdfReaderUrl(src)) throw new Error('未找到学习通 PDF 阅读器。');
  const doc = frame.contentDocument;
  if (doc && doc.URL !== 'about:blank') {
    if (!isPdfReaderUrl(doc.URL)) throw new Error('PDF 阅读器已切换页面。');
    await scrollPdfDocumentToBottom(doc, signal);
    if (!frame.isConnected || frame.src !== src || frame.contentDocument !== doc) throw new Error('PDF 阅读器已切换页面。');
    return;
  }
  const win = frame.ownerDocument.defaultView!;
  const requestId = Array.from(win.crypto.getRandomValues(new Uint32Array(4))).join('-');
  await new Promise<void>((resolve, reject) => {
    let replyOrigin: string | undefined;
    const request = () => child.postMessage({ channel, type: 'scroll-request', requestId }, '*');
    const finish = (error?: Error) => {
      win.clearInterval(retry);
      win.clearTimeout(timeout);
      win.removeEventListener('message', receive);
      signal.removeEventListener('abort', abort);
      if (error) {
        child.postMessage({ channel, type: 'scroll-cancel', requestId }, replyOrigin ?? '*');
        reject(error);
      } else resolve();
    };
    const abort = () => finish(new DOMException('PDF 阅读已取消。', 'AbortError'));
    const current = () => frame.isConnected && frame.contentWindow === child && frame.src === src;
    const receive = (event: MessageEvent) => {
      const data = event.data;
      if (event.source !== child || !isPlatformUrl(event.origin, 'chaoxing') || data?.channel !== channel || data.requestId !== requestId) return;
      if (!current()) { abort(); return; }
      if (data.type === 'scroll-ack') replyOrigin ??= event.origin;
      if (event.origin === replyOrigin && data.type === 'scroll-result' && typeof data.ok === 'boolean') {
        if (data.ok) finish();
        else {
          const message = typeof data.error === 'string' ? data.error : 'PDF 滚动失败。';
          finish(data.aborted === true ? new DOMException(message, 'AbortError') : new Error(message));
        }
      }
    };
    const retry = win.setInterval(() => {
      if (!current()) abort();
      else if (!replyOrigin) request();
    }, 300);
    const timeout = win.setTimeout(() => finish(new Error('PDF 阅读器响应超时。')), 32_000);
    signal.addEventListener('abort', abort, { once: true });
    win.addEventListener('message', receive);
    request();
  });
}

export function installPdfReaderBridge(win: Window): void {
  if (win === win.top || !isPdfReaderUrl(win.location.href) || installed.has(win)) return;
  installed.add(win);
  let active: { requestId: string; controller: AbortController } | undefined;
  win.addEventListener('pagehide', () => active?.controller.abort());
  win.addEventListener('message', (event: MessageEvent) => {
    const data = event.data;
    if (event.source !== win.parent || !isPlatformUrl(event.origin, 'chaoxing') || !isPdfReaderUrl(win.location.href)
        || data?.channel !== channel || typeof data.requestId !== 'string' || !data.requestId || data.requestId.length > 128) return;
    const requestId: string = data.requestId;
    if (data.type === 'scroll-cancel') {
      if (active?.requestId === requestId) active.controller.abort();
      return;
    }
    if (data.type !== 'scroll-request') return;
    const reply = (message: object) => win.parent.postMessage({ channel, requestId, ...message }, event.origin);
    reply({ type: 'scroll-ack' });
    if (active?.requestId === requestId) return;
    active?.controller.abort();
    const controller = new AbortController();
    active = { requestId, controller };
    void scrollPdfDocumentToBottom(win.document, controller.signal).then(
      () => reply({ type: 'scroll-result', ok: true }),
      (error: Error) => reply({ type: 'scroll-result', ok: false, error: error.message, aborted: error.name === 'AbortError' }),
    ).finally(() => { if (active?.controller === controller) active = undefined; });
  });
}
