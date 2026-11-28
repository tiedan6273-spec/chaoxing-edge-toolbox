/** A repeat command must not click Save again for the same unchanged answers. */
const receipts = new WeakMap<Document, { key: string; confirmed: boolean }>();

export function beginSave(doc: Document, key: string): 'new' | 'saved' {
  const previous = receipts.get(doc);
  if (previous?.key === key) {
    if (previous.confirmed) return 'saved';
    throw new Error('这份答案已尝试保存，但未收到明确反馈，已阻止重复保存。请在原网页手动核对保存结果。');
  }
  receipts.set(doc, { key, confirmed: false });
  return 'new';
}

export function confirmSave(doc: Document, key: string): void {
  if (receipts.get(doc)?.key === key) receipts.set(doc, { key, confirmed: true });
}
