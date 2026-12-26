import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import type { SellerRequest } from '@gyblos/core/seller-selection';
import {
  fittedSessionAnswer,
  ShortenedAnswer,
} from '@gyblos/core/session-input';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import type { BuyerQuoteWinner } from '@gyblos/node/buyer-quote-execution';
import type {
  BuyerRoutePorts,
  QuestionBound,
} from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import {
  batchSessionTerminal,
  entryDeposit,
  inspectBatchPool,
  type BatchPoolEntry,
} from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  exceedsLongInput,
} from '@gyblos/protocol/batch-channel';
import {
  BUYER_KEY_CODES,
  BuyerApiKeyError,
} from '@gyblos/protocol/buyer-api-keys';
import { CONTROL_METERING_MODES } from '@gyblos/protocol/constants';
import type {
  InferenceOfferV2,
  SignedOfferV2,
} from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  SESSION_CODES,
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { conversationTooLong } from './free-chat-error';
import { servedOptions } from './option-needs';
import type { BuyerSelectionConfig } from './selection-config';

export function openFunds(
  depositAtomic: string,
  inspect: () => Promise<readonly BatchPoolEntry[]> = () =>
    inspectBatchPool(batchPoolPathsIn(process.env)),
  now: () => number = Date.now,
): NonNullable<QuestionBound['openAtomic']> {
  let rows: ReturnType<typeof inspect> | undefined;
  return async (nodeId: string) => {
    rows ??= inspect().finally(() => (rows = undefined));
    const row = (await rows).find(
      ({ terms, stored }) =>
        terms.sellerNodeId === nodeId &&
        stored !== undefined &&
        !batchSessionTerminal(stored) &&
        !stored.requestLimitReached &&
        now() < terms.expiresAt,
    );
    if (!row?.stored) return depositAtomic;
    const open =
      BigInt(entryDeposit(row)) - BigInt(row.stored.snapshot.cumulativeAtomic);
    return String(open > 0n ? open : 0n);
  };
}

interface QuestionFunds {
  manager: {
    questionFor(input: FreeExecutionBuildInput, modelId: string): QuestionBound;
  };
  config: Pick<BuyerSelectionConfig, 'session'>;
  permission: Pick<BuyerApiKeyOperation, 'left'> | undefined;
}

export function fundedQuestion(
  { manager, config: { session }, permission }: QuestionFunds,
  input: FreeExecutionBuildInput,
  { selection }: Pick<SellerRequest, 'selection'>,
): QuestionBound {
  if (exceedsLongInput(input)) throw conversationTooLong();
  const question = manager.questionFor(input, selection.modelId);
  return {
    ...question,
    ...(session && { openAtomic: openFunds(session.depositAtomic) }),
    ...(permission && {
      keyAtomic: () => permission.left(),
    }),
  };
}

export const refusedByOlder = (
  { longInput }: QuestionBound,
  { wait }: { wait: { busyNow(): ReadonlySet<string> } },
) => Boolean(longInput?.refusedBy.size) && !wait.busyNow().size;

export type AnswerFit = (
  offer: InferenceOfferV2,
) => Promise<FreeExecutionBuildInput>;

export function answerFit(
  input: FreeExecutionBuildInput,
  question?: QuestionBound,
): AnswerFit {
  return async (offer) => {
    const fitted = async (count?: number) => ({
      ...servedOptions(input, offer),
      maxTokens: await fittedSessionAnswer(offer, input, count),
    });
    if (offer.meteringMode !== CONTROL_METERING_MODES.RECOUNTED)
      return fitted();
    const bytes = DECLARED_METER.chat(input.messages, input.tools);
    const whole = Math.min(input.maxTokens, offer.maxTokens);
    const most = await fitted(bytes);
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

const shortOfFunds = (error: unknown, nodeId: string) =>
  error instanceof InsufficientWalletBalanceError ||
  (error instanceof BuyerApiKeyError && error.code === BUYER_KEY_CODES.LIMIT) ||
  (((error instanceof UnsentChannelLimitError &&
    !(error instanceof UnsentChannelCountError)) ||
    (error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.REPLACEMENT_REQUIRED)) &&
    error.nodeId === nodeId);

export function withinFunds<Winner extends BuyerQuoteWinner, T>(
  run: (winner: Winner, requoted: boolean) => Promise<T>,
  requote: (maxTokens: number) => (winner: Winner) => Promise<Winner>,
) {
  return async (winner: Winner, requoted: boolean): Promise<T> => {
    const standard = BATCH_CHANNEL.standardOutputTokens;
    const shorten = async (current: Winner, shortest: boolean): Promise<T> => {
      try {
        return await run(current, requoted);
      } catch (error) {
        const { maxTokens } = current.quote.offer;
        if (maxTokens <= standard || !shortOfFunds(error, current.nodeId))
          throw error;
        const last =
          shortest || error instanceof InsufficientWalletBalanceError;
        const next = await requote(last ? standard : maxTokens)(current);
        if (last && next.quote.offer.maxTokens >= maxTokens) throw error;
        return shorten(next, true);
      }
    };
    return shorten(winner, false);
  };
}
