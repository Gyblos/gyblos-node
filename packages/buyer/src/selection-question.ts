import type { BuyerSelectionConfig } from './selection-config';

export async function settledQuestion(
  question: BuyerSelectionConfig['question'],
) {
  if (!question) return undefined;
  const inputTokens = await question.inputTokens().catch(() => undefined);
  if (inputTokens === undefined) return undefined;
  return {
    maxTokens: question.maxTokens,
    inputTokens: async () => inputTokens,
  };
}
