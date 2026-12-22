import { TIMEOUTS } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import type { RpcFetch } from '@gyblos/node/request-timing';
import type { BatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';

import { provingOpenings } from './channel-opening-proof';
import { readChannelRow } from './channel-reconcile-journal';
import {
  channelObserver,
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
  const afterAnswer = async (nodeId: string) => {
    const signal = AbortSignal.timeout(TIMEOUTS.rpc);
    const found = await stored(nodeId, signal).catch(() => undefined);
    if (!found) return;
    try {
      await checkAfterAnswer(
        openReads,
        found.key,
        channelObserver(rpcUrl, found.paths, found.terms, fetcher),
        found.channelId,
        signal,
      );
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
          const found = await stored(
            quote.offer.nodeId,
            AbortSignal.timeout(TIMEOUTS.rpc),
          ).catch(() => undefined);
          if (found) openReads.invalidate(found.key);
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
    answered,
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
