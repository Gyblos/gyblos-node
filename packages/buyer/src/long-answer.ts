import { BUYER_LIMITS } from '@gyblos/config';
import { questionMaximumAtomic } from '@gyblos/core/pricing-v2';
import type { SellerCandidate } from '@gyblos/core/seller-selection';
import type { QuestionBound } from '@gyblos/node/buyer-routing';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import type { ControlOfferParams } from '@gyblos/protocol/control-types';

import { SellerRefusal } from './control';
import { LONG_ANSWER } from './long-answer-constants';
import type { BuyerSelectionConfig } from './selection-config';

export type AnswerTerms = Pick<
  ControlOfferParams,
  'maxTokens' | 'maxAtomic' | 'longAnswer' | 'longInput'
>;

export class LongInputRefusal extends Error {}

export const cannotRead = (
  error: unknown,
  { free }: Pick<SellerCandidate, 'free'>,
  question: QuestionBound | undefined,
) =>
  error instanceof LongInputRefusal ||
  (free &&
    question?.longInput !== undefined &&
    error instanceof SellerRefusal &&
    error.code === CONTROL_CODES.BUSY);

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
  config: Pick<BuyerSelectionConfig, 'question' | 'request'>,
  candidate: Parameters<typeof lengthTerms>[1],
): Promise<Awaited<ReturnType<typeof lengthTerms>>> {
  const terms = await lengthTerms(config, candidate);
  if (candidate.free || !config.question?.longInput) return terms;
  const longInput = true;
  return {
    standard: { ...terms.standard, longInput },
    ...(terms.long && { long: { ...terms.long, longInput } }),
  };
}

async function lengthTerms(
  { question, request }: Pick<BuyerSelectionConfig, 'question' | 'request'>,
  candidate: Pick<SellerCandidate, 'free' | 'listing' | 'nodeId'>,
): Promise<{ standard: AnswerTerms; long?: AnswerTerms }> {
  if (candidate.free)
    return { standard: { maxTokens: request.maxTokens, maxAtomic: '0' } };
  const ceiling = request.maxAtomic;
  if (!question)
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
  const { longInput } = terms.standard;
  const older = refusals?.has(nodeId, now());
  if (older && longInput) throw new LongInputRefusal();
  if (older || !(terms.long ?? longInput)) return ask(terms.standard);
  try {
    return await ask(terms.long ?? terms.standard);
  } catch (error) {
    if (
      signal.aborted ||
      !(error instanceof SellerRefusal) ||
      error.code !== CONTROL_CODES.INVALID
    )
      throw error;
    if (longInput) {
      refusals?.add(nodeId, now());
      throw new LongInputRefusal();
    }
    const quote = await ask(terms.standard);
    refusals?.add(nodeId, now());
    return quote;
  }
}

export function readingSellers(
  {
    sellers,
    question,
    pinnedNodeId,
  }: Pick<BuyerSelectionConfig, 'sellers' | 'question' | 'pinnedNodeId'>,
  refusals: LongAnswerRefusals | undefined,
  now: number,
) {
  const asked =
    pinnedNodeId === undefined
      ? sellers
      : sellers.filter(({ nodeId }) => nodeId === pinnedNodeId);
  const older = question?.longInput?.refusedBy;
  if (!older) return asked;
  for (const { nodeId } of asked)
    if (refusals?.has(nodeId, now)) older.add(nodeId);
  const reading = asked.filter(({ nodeId }) => !older.has(nodeId));
  return reading.length || !older.size ? reading : undefined;
}

export async function pastOlderSellers<Result extends { ok: boolean }>(
  { question }: Pick<BuyerSelectionConfig, 'question'>,
  first: Result,
  again: () => Promise<Result>,
  signal?: AbortSignal,
) {
  const older = question?.longInput?.refusedBy;
  let result = first;
  for (let skipped = 0; !result.ok && older && older.size > skipped;) {
    if (signal?.aborted) break;
    skipped = older.size;
    result = await again();
  }
  return result;
}
