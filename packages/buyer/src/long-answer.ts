import { BUYER_LIMITS } from '@gyblos/config';
import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import type { SellerCandidate } from '@gyblos/core/seller-selection';
import type { QuestionBound } from '@gyblos/node/buyer-routing';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { CONTROL_CODES, REASONING_LEVELS } from '@gyblos/protocol/constants';

import { SellerRefusal } from './control';
import { LONG_ANSWER } from './long-answer-constants';
import type { BuyerSelectionConfig } from './selection-config';

export interface AnswerTerms {
  maxTokens: number;
  maxAtomic: string;
  longAnswer?: true;
}

export function createLongAnswerRefusals() {
  const refused = new Map<string, number>();
  return {
    has(nodeId: string, now: number) {
      const until = refused.get(nodeId) ?? 0;
      if (until <= now) refused.delete(nodeId);
      return until > now;
    },
    add(nodeId: string, now: number) {
      for (const [seller, until] of refused)
        if (until <= now) refused.delete(seller);
      if (refused.size < LONG_ANSWER.rememberedSellers)
        refused.set(nodeId, now + LONG_ANSWER.refusalMs);
    },
  };
}
export type LongAnswerRefusals = ReturnType<typeof createLongAnswerRefusals>;

const smaller = (first: string, second: string) =>
  BigInt(first) < BigInt(second) ? first : second;

function sharedKeyFunds(question: QuestionBound, standard: AnswerTerms) {
  const left = question.keyAtomic?.();
  if (left === undefined) return undefined;
  const others =
    BigInt(standard.maxAtomic) * BigInt(BUYER_LIMITS.maxConcurrent - 1);
  return String(BigInt(left) - others);
}

export async function answerTerms(
  { question, request }: Pick<BuyerSelectionConfig, 'question' | 'request'>,
  candidate: Pick<SellerCandidate, 'free' | 'listing' | 'nodeId' | 'reasoning'>,
): Promise<{ standard: AnswerTerms; long?: AnswerTerms }> {
  if (candidate.free)
    return { standard: { maxTokens: request.maxTokens, maxAtomic: '0' } };
  const ceiling = request.maxAtomic;
  if (!question || candidate.reasoning !== REASONING_LEVELS.OFF)
    return { standard: { maxTokens: request.maxTokens, maxAtomic: ceiling } };
  const inputTokens = await question.inputTokens().catch(() => undefined);
  const { inputAtomicPerMtok, outputAtomicPerMtok } = candidate.listing.pricing;
  const maximum = (tokens: number, most: string) =>
    inputTokens === undefined
      ? most
      : questionMaximumAtomic(
          inputTokens,
          tokens,
          { inputAtomicPerMtok, outputAtomicPerMtok },
          most,
        );
  const standard = {
    maxTokens: Math.min(request.maxTokens, BATCH_CHANNEL.standardOutputTokens),
    maxAtomic: maximum(
      Math.min(question.maxTokens, BATCH_CHANNEL.standardOutputTokens),
      ceiling,
    ),
  };
  const wanted = Math.min(question.maxTokens, candidate.listing.contextTokens);
  if (wanted <= BATCH_CHANNEL.standardOutputTokens) return { standard };
  const open = await question
    .openAtomic?.(candidate.nodeId)
    .catch(() => undefined);
  const most = [open, sharedKeyFunds(question, standard)]
    .filter((funds) => funds !== undefined)
    .reduce(smaller, ceiling);
  if (BigInt(most) < BigInt(standard.maxAtomic)) return { standard };
  return {
    standard,
    long: {
      maxTokens: wanted,
      maxAtomic: maximum(wanted, most),
      longAnswer: true,
    },
  };
}

export async function quoteAnswer<Quote>(
  terms: Awaited<ReturnType<typeof answerTerms>>,
  ask: (terms: AnswerTerms) => Promise<Quote>,
  nodeId: string,
  now: () => number,
  signal: AbortSignal,
  refusals?: LongAnswerRefusals,
): Promise<Quote> {
  if (!terms.long || refusals?.has(nodeId, now())) return ask(terms.standard);
  try {
    return await ask(terms.long);
  } catch (error) {
    if (
      signal.aborted ||
      !(error instanceof SellerRefusal) ||
      error.code !== CONTROL_CODES.INVALID
    )
      throw error;
    const quote = await ask(terms.standard);
    refusals?.add(nodeId, now());
    return quote;
  }
}
