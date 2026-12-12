import { digest } from '../activity/types';
import { REVIEW_RESPONSE_LIMIT } from '../api-settings/model-client';
import { isQuestionReviewRequest, type QuestionReviewRequest, type QuestionReviewResult } from './review';
import type { AnswerRow } from './types';

type BatchResult = { result: QuestionReviewResult; reviewedAt: string };
export type ReviewCache = Map<string, Map<string, BatchResult>>;

/** Leave room for explanations, JSON escaping and a longer independent solution.
 * These are local character estimates, not a provider token or price prediction. */
function partition(items: QuestionReviewRequest['items']) {
  const batches: QuestionReviewRequest[] = [];
  let input = 0, output = 0, images = 0;
  for (const item of items) {
    const answer = JSON.stringify(item.currentAnswer).length;
    const prompt = JSON.stringify(item.question).length + answer + 100;
    const estimate = 220 + Math.max(answer * 2, item.question.kind === 'program' ? 4096 : item.question.kind === 'completion' ? 512 : 48);
    const bytes = item.images.reduce((sum, value) => sum + value.length, 0);
    if (!batches.length || input + prompt > 96_000 || output + estimate > REVIEW_RESPONSE_LIMIT / 4 || images + bytes > 24_000_000) {
      batches.push({ batchId: crypto.randomUUID(), items: [] });
      input = output = images = 0;
    }
    batches[batches.length - 1].items.push(item);
    input += prompt;
    output += estimate;
    images += bytes;
  }
  if (!batches.every(isQuestionReviewRequest)) throw new Error('复检数据不完整或单题超出大小限制，尚未请求 AI。');
  return batches;
}

export async function prepareReviewBatches(items: QuestionReviewRequest['items'], rows: AnswerRow[], cache: ReviewCache, force: boolean) {
  const batches = partition(items);
  let offset = 0;
  const parts: Array<{ request: QuestionReviewRequest; key: string; targets: AnswerRow[]; saved?: BatchResult }> = [];
  for (const request of batches) {
    const targets = rows.slice(offset, offset + request.items.length);
    offset += targets.length;
    const key = await digest([targets.map(row => [row.id, row.target.question.fingerprint]), request.items]);
    let saved: BatchResult | undefined;
    if (!force) for (const snapshot of cache.values()) saved = snapshot.get(key) ?? saved;
    parts.push({ request, key, targets, saved });
  }
  const snapshotKey = await digest(parts.map(part => part.key));
  const snapshot = new Map<string, BatchResult>();
  return {
    parts,
    requests: parts.filter(part => !part.saved).length,
    // Register only after user confirmation. A stopped run keeps completed batches.
    begin() {
      if (force) for (const previous of cache.values()) for (const part of parts) previous.delete(part.key);
      for (const part of parts) if (part.saved) snapshot.set(part.key, part.saved);
      cache.delete(snapshotKey);
      cache.set(snapshotKey, snapshot);
      if (cache.size > 3) cache.delete(cache.keys().next().value!);
    },
    record(part: typeof parts[number], result: QuestionReviewResult) {
      const ids = new Set(part.request.items.map(item => item.questionId));
      if (result.batchId !== part.request.batchId || !result.items.every(item => ids.delete(item.questionId)) || ids.size) {
        throw new Error('复检批次或题目编号不一致，未应用本次结果。');
      }
      const saved = { result, reviewedAt: new Date().toISOString() };
      snapshot.set(part.key, saved);
      return saved;
    },
  };
}
