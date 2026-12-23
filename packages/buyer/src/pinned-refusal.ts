import {
  PINNED_REJECTIONS,
  SELLER_BADGES,
  SELLER_SELECTION_CODES,
  type PinnedRejection,
} from '@gyblos/core/constants';
import { pinnedRejection } from '@gyblos/core/seller-selection';
import {
  fetchModels,
  fetchSellers,
  type DiscoveryFetch,
} from '@gyblos/discovery-http';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { BUYER_DISCOVERY, SELLER_FAILURE_PHASES } from './constants';
import { FreeSelectionFailure } from './free-execution';
import type { PreparedSelection } from './free-selection';
import type { BuyerExecutionFactory } from './free-startup';
import { routedRequest } from './model-routes';
import type { BuyerSelectionConfig } from './selection-config';
import type { SellerFailure } from './seller-failures';
import type { BuyerStartupOptions } from './session-requirements';

const LOOKUP = { models: 20, timeoutMs: 3_000 } as const;
const TEXTS: Record<PinnedRejection, string> = {
  [PINNED_REJECTIONS.PRICE]:
    'This seller charges more than your price limits. Raise them with `gyblos buyer auto <max input> <max output>` (USDC per million tokens) and restart the buyer, or choose another seller with `gyblos buyer sellers`.',
  [PINNED_REJECTIONS.MAXIMUM]:
    'Your maximum per answer is too low for this seller. Raise it, for example with `gyblos buyer max 0.10`, and restart the buyer.',
  [PINNED_REJECTIONS.MODEL]:
    'This seller does not serve this model. Find one that does with `gyblos buyer sellers --model <model id>`, then start again with `--seller <NodeId>`.',
  [PINNED_REJECTIONS.UNKNOWN]:
    'No seller with this NodeId was found. Copy the full NodeId from `gyblos buyer sellers` and start again with `--seller <NodeId>`.',
  [PINNED_REJECTIONS.OFFLINE]:
    'This seller is not answering right now. Try again later, or choose another with `gyblos buyer sellers`.',
};
const CONFIGURED_PRICE =
  'This seller charges more than your price limits. Raise `price_ceilings` in `config.toml` and restart the buyer.';

const silent = ({ phase, code }: SellerFailure) =>
  code !== CONTROL_CODES.BUSY &&
  (phase === SELLER_FAILURE_PHASES.CONNECT ||
    phase === SELLER_FAILURE_PHASES.TIMEOUT);

type Request = BuyerSelectionConfig['request'];
type Execute = Awaited<ReturnType<BuyerExecutionFactory>>['execute'];

interface IndexReader {
  baseUrl: string;
  fetch: DiscoveryFetch;
  now: () => number;
  signal: AbortSignal;
}

async function listedSeller(
  index: IndexReader,
  model: string,
  nodeId: string,
  maxPages: number,
) {
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const { sellers, next } = await fetchSellers({
      ...index,
      model,
      limit: BUYER_DISCOVERY.pageSize,
      cursor,
    });
    const found = sellers.find((seller) => seller.catalog.nodeId === nodeId);
    if (found) return found;
    if (next === null) return undefined;
    cursor = next;
  }
  throw new Error('The index was not read to its end.');
}

async function indexedRejection(
  config: BuyerSelectionConfig,
  request: Request,
  nodeId: string,
  index: IndexReader,
  met: () => Promise<boolean>,
): Promise<PinnedRejection | undefined> {
  const { modelId } = request.selection;
  const pages = config.discovery?.maxPages ?? BUYER_DISCOVERY.maxPages;
  const listed = await listedSeller(index, modelId, nodeId, pages);
  if (listed)
    return pinnedRejection(
      request,
      { ...listed, badge: SELLER_BADGES.DECLARED_USAGE, openChannel: false },
      index.now(),
    );
  const models = await fetchModels(index);
  if (models.length > LOOKUP.models) return undefined;
  const others = await Promise.all(
    models
      .filter((model) => model !== modelId)
      .map((model) => listedSeller(index, model, nodeId, pages)),
  );
  if (others.some((seller) => seller !== undefined))
    return PINNED_REJECTIONS.MODEL;
  return (await met()) ? PINNED_REJECTIONS.OFFLINE : PINNED_REJECTIONS.UNKNOWN;
}

export function pinnedRefusals(
  prepared: PreparedSelection,
  options: BuyerStartupOptions,
  fetch: DiscoveryFetch = globalThis.fetch,
  now: () => number = Date.now,
) {
  const { config } = prepared;
  const failures = new Map<string, SellerFailure>();
  const nodeId = config.pinnedNodeId;
  const onSellerFailure = (failure: SellerFailure) => {
    if (failure.nodeId === nodeId) failures.set(failure.nodeId, failure);
    return options.onSellerFailure?.(failure);
  };
  const met = async () =>
    (nodeId !== undefined && prepared.stats.rows.has(nodeId)) ||
    ((await options.readListings?.()) ?? []).some(
      (listing) => listing.nodeId === nodeId,
    );
  const reason = async (
    pinned: string,
    { decision }: FreeSelectionFailure,
    request: Request,
  ): Promise<PinnedRejection | undefined> => {
    if ('pinned' in decision && decision.pinned)
      return pinnedRejection(request, decision.pinned, now());
    const failure = failures.get(pinned);
    if (failure) return silent(failure) ? PINNED_REJECTIONS.OFFLINE : undefined;
    if (!config.discovery) return undefined;
    return indexedRejection(
      config,
      request,
      pinned,
      {
        baseUrl: config.discovery.baseUrl,
        fetch,
        now,
        signal: AbortSignal.timeout(LOOKUP.timeoutMs),
      },
      met,
    );
  };
  const text = (rejection: PinnedRejection) =>
    rejection === PINNED_REJECTIONS.PRICE &&
    (config.sellers.length > 0 ||
      !config.discovery?.open ||
      options.pinnedNodeId === undefined)
      ? CONFIGURED_PRICE
      : TEXTS[rejection];
  const explain = async (
    error: unknown,
    request: Request = config.request,
  ): Promise<unknown> => {
    if (
      nodeId === undefined ||
      !(error instanceof FreeSelectionFailure) ||
      error.decision.code !== SELLER_SELECTION_CODES.PINNED_REJECTED
    )
      return error;
    const found = await reason(nodeId, error, request).catch(() => undefined);
    failures.delete(nodeId);
    return found === undefined
      ? error
      : new FreeSelectionFailure(error.decision, error.retryAt, text(found));
  };
  return {
    options: { ...options, onSellerFailure, explainRefusal: explain },
    explained:
      (execute: Execute): Execute =>
      (...input) =>
        execute(...input).catch(async (error: unknown) => {
          const [, , , model] = input;
          throw await explain(error, routedRequest(config.request, model));
        }),
  };
}
