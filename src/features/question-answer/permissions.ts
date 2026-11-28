import { isFeatureEnabled, type Settings } from '../toolbox-settings/types';
import type { AnswerPageCommand } from './types';

export function canPreviewQuestions(settings: Settings | undefined): boolean {
  return Boolean(settings && (isFeatureEnabled(settings, 'question-answer') || isFeatureEnabled(settings, 'question-extract') || isFeatureEnabled(settings, 'ai-answer')));
}

/** AI review can read answers/images independently of automatic filling. */
export function canUseQuestionAnswerOperation(settings: Settings | undefined, action: AnswerPageCommand['action'] | 'scan'): boolean {
  if (action === 'cancel') return true;
  if (action === 'scan' || action === 'inspect' || action === 'read') return canPreviewQuestions(settings);
  if (action === 'images' && settings && isFeatureEnabled(settings, 'ai-answer')) return true;
  return Boolean(settings && isFeatureEnabled(settings, 'question-answer'));
}
