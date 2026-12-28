import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchFail } from '@gyblos/protocol/batch-channel';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import {
  openBuyerChannel,
  verifyBuyerQuote,
  verifyPreparation,
} from './batch-buyer-execution';
import type { BuyerBatchContext } from './batch-buyer-types';
import { openSessionBuyer } from './batch-opening-sign';
import { meterForModel } from './buyer-channel-prepare';
import {
  openingSink,
  recoverBuyerOpening,
  rejectUnopenedQuote,
} from './buyer-opening-retry';

export async function runBuyerOpening<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal,
) {
  const { options, terms, blockMode } = context;
  const meter = meterForModel(options, quote.offer);
  if (blockMode && typeof meter.stablePrefix !== 'function')
    return batchFail(PAID_EXECUTION_CODES.UNSUPPORTED);
  const verify = (current: AbortSignal) =>
    verifyBuyerQuote(context, quote, current);
  const unsent = rejectUnopenedQuote(terms.sellerNodeId);
  await verify(signal).catch(unsent);
  if (!options.preparation?.consume(quote, terms, blockMode, false))
    await verifyPreparation(context, quote, signal, false).catch(unsent);
  await verify(signal).catch(unsent);
  await recoverBuyerOpening(
    options.buyer,
    async () => {
      signal.throwIfAborted();
      const payload = await openSessionBuyer(
        context,
        quote,
        blockMode,
        signal,
      ).catch(unsent);
      const channelId = options.buyer.snapshot().channelId;
      await verify(signal).catch(unsent);
      return () =>
        openBuyerChannel(context, { quote, channelId }, signal, payload);
    },
    verify,
    signal,
    options.financialPermission,
    openingSink(options.onOpeningProgress, quote.offer.requestId),
  );
}

export type ExclusiveLock = <T, Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  operation: (signal: AbortSignal) => Promise<T>,
  external: AbortSignal | undefined,
  network: boolean,
  timeoutMs: number,
) => Promise<T>;

export function openBuyerBatch<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  signal: AbortSignal | undefined,
  lock: ExclusiveLock,
) {
  return lock(
    context,
    (current) => runBuyerOpening(context, quote, current),
    signal,
    true,
    BATCH_SESSION_DEFAULTS.openMs + BATCH_SESSION_DEFAULTS.operationMs,
  );
}

export type ResendSignals = [signal: AbortSignal, enough: AbortSignal];

export function resendBuyerOpening<Remote extends BatchDestination>(
  context: BuyerBatchContext<Remote>,
  quote: SignedOfferV2,
  [signal, enough]: ResendSignals,
  lock: ExclusiveLock,
) {
  const { buyer } = context.options;
  const { channelId } = buyer.snapshot();
  return lock(
    context,
    async (current) => {
      const payload = await buyer.open();
      return openBuyerChannel(
        context,
        { quote, channelId },
        AbortSignal.any([current, enough]),
        payload,
      );
    },
    signal,
    true,
    BATCH_SESSION_DEFAULTS.openMs,
  );
}
