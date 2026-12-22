import { TIMEOUTS } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import type { RpcFetch } from '@gyblos/node/request-timing';
import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { provingOpenings } from './channel-opening-proof';
import { readChannelRow } from './channel-reconcile-journal';
import {
  channelObserver,
  channelObserversAt,
  observationKey,
  openReads,
} from './channel-reconcile-observer';
import { createChannelRefresh } from './channel-refresh';
import { checkAfterAnswer } from './channel-reuse';

function storedChannelAt(rpcUrl: string) {
  return async (nodeId: string, signal: AbortSignal) => {
    const { paths, stored } = await readChannelRow(
      batchPoolPathsIn(process.env),
      nodeId,
      signal,
    );
    const channelId = stored?.snapshot.channelId;
    if (!stored || !channelId) return undefined;
    return {
      paths,
      terms: stored.terms,
      channelId,
      key: observationKey(rpcUrl, paths, stored.terms, channelId),
    };
  };
}

export function channelChecksAt(rpcUrl: string, fetcher?: RpcFetch) {
  const refresh = createChannelRefresh(openReads);
  const stored = storedChannelAt(rpcUrl);
  const observerFor = channelObserversAt(rpcUrl, fetcher);
  const bounded = () =>
    AbortSignal.any([refresh.closing, AbortSignal.timeout(TIMEOUTS.rpc)]);
  const afterAnswer = async (nodeId: string) => {
    const found = await stored(nodeId, bounded()).catch(() => undefined);
    if (!found) return;
    try {
      const { key, paths, terms, channelId } = found;
      const observer = observerFor(key, paths, terms);
      if (openReads.outlasted(key))
        await openReads.background(
          key,
          async () =>
            (await observer.status(channelId, bounded())) ===
            SESSION_STATES.OPEN,
        );
      await checkAfterAnswer(openReads, key, observer, channelId, bounded());
      if (openReads.fresh(found.key))
        refresh.used(found.key, async (closing) =>
          channelObserver(rpcUrl, found.paths, found.terms).unchanged(
            found.channelId,
            closing,
          ),
        );
    } catch {
      openReads.invalidate(found.key);
    }
  };
  const answered =
    <Args extends unknown[], Result>(
      execute: (quote: SignedOfferV2, ...rest: Args) => Promise<Result>,
    ) =>
    async (quote: SignedOfferV2, ...rest: Args) => {
      const result = await execute(quote, ...rest).catch(
        async (error: unknown) => {
          await stored(
            quote.offer.nodeId,
            AbortSignal.timeout(TIMEOUTS.rpc),
          ).then(
            (found) => found && openReads.invalidate(found.key),
            () => openReads.clear(),
          );
          throw error;
        },
      );
      void afterAnswer(quote.offer.nodeId);
      return result;
    };
  return {
    async channelCurrent(quote: SignedOfferV2, signal: AbortSignal) {
      const found = await stored(quote.offer.nodeId, signal).catch(
        () => undefined,
      );
      return found !== undefined && openReads.fresh(found.key);
    },
    proving: (opened: Promise<BatchBuyerPool>) =>
      provingOpenings(openReads, stored, opened),
    managed<Args extends unknown[], Result>(manager: {
      execute: (quote: SignedOfferV2, ...rest: Args) => Promise<Result>;
      close: () => Promise<void>;
    }) {
      return {
        execute: answered(manager.execute),
        async close() {
          refresh.close();
          await manager.close();
        },
      };
    },
  };
}
