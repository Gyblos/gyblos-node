// Attributes only verified buyer outcomes to a delegated key; failed/unknown paid work keeps its reservation.
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  DeclinedChannelRequest,
  UnopenedQuoteError,
  UnsentChannelPeerError,
  UnsentSessionPreflightError,
} from '@gyblos/node/batch-buyer';
import {
  BuyerKeyLimitError,
  type BuyerApiKeyOperation,
  type BuyerApiKeys,
} from '@gyblos/node/buyer-api-keys';
import {
  InsufficientWalletBalanceError,
  PaidUndeliveredError,
  UnsentBalanceFreeingError,
} from '@gyblos/node/buyer-paid-error';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  UnsentChannelRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import { sessionApproval } from '@gyblos/node/session-accounting';
import { UnsentChannelLimitError } from '@gyblos/node/session-policy';
import {
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
  BuyerApiKeyError,
  buyerKeyFail,
} from '@gyblos/protocol/buyer-api-keys';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { FreeSelectionFailure } from './free-execution';
import type {
  ChatPayment,
  ChatResult,
  FreeChatStreamExecutor,
} from './free-sse';
import {
  checkManagedQuote,
  managedBinding,
  managedPermission,
  type BoundOperation,
  type ManagedLimit,
} from './managed-permission';
import type { RoutedModel } from './model-routes';

export function reserveApiKey(
  operation: BuyerApiKeyOperation | undefined,
  quote: SignedOfferV2,
  signal?: AbortSignal,
) {
  return reserveMaximum(quote.offer.maxAtomic, operation, quote, signal);
}
async function reserveMaximum(
  maxAtomic: string,
  operation: BuyerApiKeyOperation | undefined,
  quote: SignedOfferV2,
  signal?: AbortSignal,
) {
  if (!operation) return;
  checkManagedQuote(operation, quote);
  operation.signal.throwIfAborted();
  signal?.throwIfAborted();
  await operation.reserve({
    maxAtomic,
    requestId: quote.offer.requestId,
    requestDigest: quote.offer.requestDigest,
    sellerNodeId: quote.offer.nodeId,
  });
  const cancelled = operation.signal.aborted ? operation.signal : signal;
  if (cancelled?.aborted) {
    await operation.releaseUnsent().catch(() => undefined);
    cancelled.throwIfAborted();
  }
}
export async function executeApiKeyFree(
  operation: BuyerApiKeyOperation | undefined,
  quote: SignedOfferV2,
  signal: AbortSignal,
  execute: () => Promise<ChatResult | undefined>,
) {
  await reserveMaximum('0', operation, quote, signal);
  const result = await execute().catch(async (error: unknown) => {
    if (
      error instanceof UnsentSellerBusyError &&
      error.nodeId === quote.offer.nodeId &&
      operation?.reserved()
    )
      await operation.releaseUnsent();
    throw error;
  });
  if (operation?.reserved()) {
    if (result === undefined) await operation.releaseUnsent();
    else await operation.complete('0', BUYER_KEY_CHARGE.SETTLED);
  }
  return result;
}
export async function executeApiKeySession<T>(
  operation: BoundOperation | undefined,
  nodeId: string,
  execute: () => Promise<T>,
) {
  try {
    return await execute();
  } catch (error) {
    if (
      error instanceof DeclinedChannelRequest &&
      error.nodeId === nodeId &&
      operation?.reserved()
    ) {
      if (error.code === PAID_EXECUTION_CODES.UNSUPPORTED)
        await operation.releaseUnsent();
      else await operation.complete('0', BUYER_KEY_CHARGE.SETTLED);
    }
    if (
      error instanceof PaidUndeliveredError &&
      error.nodeId === nodeId &&
      operation?.reserved()
    ) {
      const { managed } = operation;
      const amount = error.approval.approvedAtomic;
      if (
        managed &&
        error.revealed &&
        !error.remote &&
        (error.code === PAID_EXECUTION_CODES.INTERNAL ||
          error.code === PAID_EXECUTION_CODES.TIMEOUT)
      ) {
        await operation
          .complete(amount, BUYER_KEY_CHARGE.APPROVED, {
            failure: error,
            requestId: managed.requestId,
            bindingDigest: managedBinding(managed),
          })
          .catch(() => {
            throw error;
          });
      } else await operation.complete(amount, BUYER_KEY_CHARGE.APPROVED);
    }
    // Only locally proven unsent requests release their matching reservation.
    if (
      (error instanceof InsufficientWalletBalanceError ||
        ((error instanceof UnsentSellerChoiceError ||
          error instanceof UnsentSellerBusyError ||
          error instanceof UnsentChannelRequestError ||
          error instanceof UnsentChannelLimitError ||
          error instanceof UnsentChannelPeerError ||
          error instanceof UnsentBalanceFreeingError ||
          error instanceof UnopenedQuoteError) &&
          error.nodeId === nodeId)) &&
      operation?.reserved()
    )
      await operation.releaseUnsent();
    throw error;
  }
}
function charge(payment: ChatPayment) {
  if (payment.verdict === SESSION_VERDICTS.APPROVED && payment.session) {
    const approved = sessionApproval(payment.session);
    if (payment.expectedAtomic !== approved.approvedAtomic)
      return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
    return { atomic: approved.approvedAtomic, kind: BUYER_KEY_CHARGE.APPROVED };
  }
  return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
}
async function complete(
  operation: BuyerApiKeyOperation,
  payment: ChatPayment | undefined,
  managed?: ManagedLimit,
  answer?: ChatResult,
) {
  if (!operation.reserved()) return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
  if (payment) {
    const result = charge(payment);
    await operation.complete(
      result.atomic,
      result.kind,
      managed && payment.session && answer
        ? {
            session: payment.session,
            bindingDigest: managedBinding(managed),
            usage: answer.usage,
            finishReason: answer.finishReason,
          }
        : undefined,
    );
  } else {
    if (operation.maximum() !== '0')
      return buyerKeyFail(BUYER_KEY_CODES.REVIEW);
    await operation.complete('0', BUYER_KEY_CHARGE.SETTLED);
  }
}
export async function recordApiKeyPayment(
  operation: BoundOperation | undefined,
  payment: ChatPayment,
  answer?: ChatResult,
) {
  if (!operation || operation.completed()) return;
  if (payment.verdict === SESSION_VERDICTS.APPROVED)
    await complete(operation, payment, operation.managed, answer);
}
export class KeyQuestionHeld extends Error {
  constructor(
    readonly refusal: unknown,
    readonly returned: Promise<void>,
  ) {
    super();
  }
}
const OVER_KEY: ReadonlySet<string> = new Set([
  SELLER_SELECTION_CODES.PRICE_ABOVE_BUDGET,
  SELLER_SELECTION_CODES.NO_CANDIDATES,
]);
const budgetRefusal = (error: unknown) =>
  error instanceof FreeSelectionFailure
    ? OVER_KEY.has(error.decision.code)
    : error instanceof UnsentSessionPreflightError &&
      error.code === PAID_EXECUTION_CODES.BUDGET_EXHAUSTED;
function heldByKey(error: unknown, operation: BuyerApiKeyOperation) {
  if (operation.reserved()) return undefined;
  if (error instanceof BuyerKeyLimitError) return error.returned;
  return budgetRefusal(error) ? operation.returned() : undefined;
}
export class UnsentKeyReview extends BuyerApiKeyError {
  constructor() {
    super(BUYER_KEY_CODES.REVIEW);
  }
}
export async function executeApiKey(
  keys: BuyerApiKeys | undefined,
  keyId: string | undefined,
  signal: AbortSignal,
  execute: (
    signal: AbortSignal,
    operation?: BuyerApiKeyOperation,
  ) => Promise<ChatResult>,
  managed?: ManagedLimit,
) {
  try {
    void keys?.reconcileAbandoned().catch(() => undefined);
    keys?.writable();
  } catch (error) {
    if (
      error instanceof BuyerApiKeyError &&
      error.code === BUYER_KEY_CODES.REVIEW
    )
      throw new UnsentKeyReview();
    throw error;
  }
  if (!keys || !keyId) return execute(signal);
  const operation = keys.operation(
    keyId,
    managed && {
      requestId: managed.requestId,
      bindingDigest: managedBinding(managed),
      signal,
    },
  );
  const current = AbortSignal.any([signal, operation.signal]);
  try {
    const result = await execute(
      current,
      managedPermission(operation, managed),
    );
    if (!operation.completed())
      await complete(operation, result.payment, managed, result);
    return result;
  } catch (error) {
    // A verified free route cannot create a financial obligation. Paid errors remain under review.
    if (operation.reserved() && operation.maximum() === '0')
      await operation
        .complete('0', BUYER_KEY_CHARGE.SETTLED)
        .catch(() => undefined);
    const returned = heldByKey(error, operation);
    if (returned && !current.aborted)
      throw new KeyQuestionHeld(error, returned);
    throw error;
  } finally {
    operation.abandon();
  }
}

export function buyerApiKeyExecutors(
  keys: BuyerApiKeys | undefined,
  keyId: string | undefined,
  execute: (
    input: FreeExecutionBuildInput,
    signal: AbortSignal,
    onDelta?: undefined,
    model?: RoutedModel,
    permission?: BuyerApiKeyOperation,
  ) => Promise<ChatResult>,
  stream?: FreeChatStreamExecutor,
  managed?: ManagedLimit,
) {
  return {
    execute: (
      input: FreeExecutionBuildInput,
      signal: AbortSignal,
      _delta?: undefined,
      model?: RoutedModel,
    ) =>
      executeApiKey(
        keys,
        keyId,
        signal,
        (current, permission) =>
          execute(input, current, undefined, model, permission),
        managed,
      ),
    stream: stream
      ? (
          input: FreeExecutionBuildInput,
          signal: AbortSignal,
          onDelta: (
            text: string,
            requestDigest?: string,
            reasoning?: boolean,
          ) => Promise<void>,
          model?: RoutedModel,
        ) =>
          executeApiKey(
            keys,
            keyId,
            signal,
            (current, permission) =>
              stream(input, current, onDelta, model, permission),
            managed,
          )
      : undefined,
  };
}
