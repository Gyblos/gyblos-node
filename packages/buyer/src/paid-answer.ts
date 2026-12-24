import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import type { SellerRequest } from '@gyblos/core/seller-selection';
import {
  fittedSessionAnswer,
  ShortenedAnswer,
} from '@gyblos/core/session-input';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import type {
  BuyerRoutePorts,
  QuestionBound,
} from '@gyblos/node/buyer-routing';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  batchSessionTerminal,
  inspectBatchPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  exceedsLongInput,
} from '@gyblos/protocol/batch-channel';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';
import type {
  InferenceOfferV2,
  SignedOfferV2,
} from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';

import { conversationTooLong } from './free-execution';
import type { BuyerSelectionConfig } from './selection-config';

export function openFunds(
  depositAtomic: string,
  inspect: () => Promise<readonly BatchPoolEntry[]> = () =>
    inspectBatchPool(batchPoolPathsIn(process.env)),
  now: () => number = Date.now,
): NonNullable<QuestionBound['openAtomic']> {
  let rows: ReturnType<typeof inspect> | undefined;
  return async (nodeId: string) => {
    rows ??= inspect();
    const row = (await rows).find(
      ({ terms, stored }) =>
        terms.sellerNodeId === nodeId &&
        stored !== undefined &&
        !batchSessionTerminal(stored) &&
        now() < terms.expiresAt,
    );
    if (!row?.stored) return depositAtomic;
    const { cumulativeAtomic, reservedAtomic } = row.stored.snapshot;
    const open =
      BigInt(row.terms.depositAtomic) -
      BigInt(cumulativeAtomic) -
      BigInt(reservedAtomic);
    return String(open > 0n ? open : 0n);
  };
}

export function fundedQuestion(
  manager: {
    questionFor(input: FreeExecutionBuildInput, modelId: string): QuestionBound;
  },
  input: FreeExecutionBuildInput,
  { selection }: Pick<SellerRequest, 'selection'>,
  { session }: Pick<BuyerSelectionConfig, 'session'>,
): QuestionBound {
  if (exceedsLongInput(input)) throw conversationTooLong();
  const question = manager.questionFor(input, selection.modelId);
  return session
    ? { ...question, openAtomic: openFunds(session.depositAtomic) }
    : question;
}

export const refusedByOlder = ({ longInput }: QuestionBound) =>
  Boolean(longInput?.refusedBy.size);

export type AnswerFit = (
  offer: InferenceOfferV2,
) => Promise<FreeExecutionBuildInput>;

export function answerFit(
  input: FreeExecutionBuildInput,
  question?: QuestionBound,
): AnswerFit {
  return async (offer) => {
    const fitted = (count?: number) => ({
      ...input,
      maxTokens: fittedSessionAnswer(offer, input, count),
    });
    if (offer.meteringMode !== CONTROL_METERING_MODES.RECOUNTED)
      return fitted();
    const bytes = DECLARED_METER.chat(input.messages, input.tools);
    const whole = Math.min(input.maxTokens, offer.maxTokens);
    const most = fitted(bytes);
    return most.maxTokens === whole &&
      bytes + whole <= offer.model.contextTokens
      ? most
      : fitted(await question?.inputTokens().catch(() => undefined));
  };
}

export function fittedPreflight(
  manager: {
    preflight(
      quote: SignedOfferV2,
      input: FreeExecutionBuildInput,
      signal: AbortSignal,
    ): Promise<void>;
  },
  fit: AnswerFit,
) {
  return {
    preflight: async (
      quote: SignedOfferV2,
      input: FreeExecutionBuildInput,
      signal: AbortSignal,
    ) => {
      const fitted = await fit(quote.offer);
      await manager.preflight(quote, fitted, signal);
      const standard = Math.min(
        input.maxTokens,
        quote.offer.maxTokens,
        BATCH_CHANNEL.standardOutputTokens,
      );
      if (fitted.maxTokens < standard) throw new ShortenedAnswer();
    },
  };
}

export function askingFor<T>(
  select: BuyerRoutePorts<T>['select'],
  question: QuestionBound | undefined,
  maxTokens: number,
): BuyerRoutePorts<T>['select'] {
  if (!question) return select;
  return (excluded, signal, route) =>
    select(excluded, signal, {
      ...route,
      question: { ...question, maxTokens },
    });
}

export function withinWallet<Winner extends BuyerQuoteWinner, T>(
  run: (winner: Winner, requoted: boolean) => Promise<T>,
  shorter: (winner: Winner) => Promise<Winner>,
) {
  return async (winner: Winner, requoted: boolean): Promise<T> => {
    try {
      return await run(winner, requoted);
    } catch (error) {
      if (
        !(error instanceof InsufficientWalletBalanceError) ||
        error.shortfall.balance_atomic === '0' ||
        winner.quote.offer.maxTokens <= BATCH_CHANNEL.standardOutputTokens
      )
        throw error;
      return run(await shorter(winner), requoted);
    }
  };
}
