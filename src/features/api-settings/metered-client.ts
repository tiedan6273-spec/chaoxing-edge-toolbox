import { requestChatCompletion as request, ModelRequestError, type ChatCompletionOptions } from './model-client';
import type { TokenUsage } from '../activity/types';
export type { ChatContentPart, ChatMessage } from './model-client';

/** Every extension-owned model request, including tests and reviews, shares one durable budget. */
export const requestChatCompletion: typeof request = async (config, messages, signal, progress, options: ChatCompletionOptions = {}) => {
  if (signal.aborted) throw new ModelRequestError('cancelled', '已取消生成。');
  const { beginUsage, finishUsage, UsageBudgetError } = await import('../activity/usage-background');
  if (signal.aborted) throw new ModelRequestError('cancelled', '已取消生成。');
  const ticket = await beginUsage(config).catch(error => {
    if (signal.aborted) throw new ModelRequestError('cancelled', '已取消生成。');
    throw new ModelRequestError('budget', error instanceof UsageBudgetError ? error.message : '无法可靠记录 AI 用量，已停止请求；请检查扩展存储后重试。');
  });
  let usage: TokenUsage | 'not-sent' | undefined;
  try {
    if (signal.aborted) {
      usage = 'not-sent';
      throw new ModelRequestError('cancelled', '请求发送前已取消，未计入用量。');
    }
    return await request(config, messages, signal, progress, { ...options, onUsage: value => { usage = value; options.onUsage?.(value); } });
  } catch (error) {
    // Explicit HTTP rejection happened before generation; it must not poison a budget as unknown usage.
    if (!usage && error instanceof ModelRequestError && [400, 401, 402, 403, 404, 422, 429].includes(error.httpStatus ?? 0)) {
      usage = { input: 0, output: 0, cached: 0, reasoning: 0 };
    }
    throw error;
  } finally {
    await finishUsage(ticket, usage).catch(() => { throw new ModelRequestError('usage-storage', 'AI 请求已结束，但用量保存失败。请核对账单并检查扩展存储，避免重复请求。'); });
  }
};
