import { AsyncLocalStorage } from 'node:async_hooks';

import { discoveryFeed } from '@gyblos/config/network';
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

import {
  BUYER_DISCOVERY,
  ERROR_DIAGNOSTICS,
  SELLER_FAILURE_PHASES,
  SELLER_FAILURES,
} from './constants';
import { FreeSelectionFailure } from './free-execution';
import type { BuyerExecutionFactory } from './free-startup';
import { routedRequest } from './model-routes';
import { pinnedFallback } from './pinned-policy';
import { automaticRequest } from './quote-selection';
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

const UNANSWERED: ReadonlySet<string> = new Set([
  ERROR_DIAGNOSTICS.TIMEOUT,
  SELLER_FAILURES.UNKNOWN,
]);
const silent = ({ phase, code }: SellerFailure) =>
  UNANSWERED.has(code) &&
  (phase === SELLER_FAILURE_PHASES.CONNECT ||
    phase === SELLER_FAILURE_PHASES.TIMEOUT);

type Request = BuyerSelectionConfig['request'];
interface RefusalContext {
  config: BuyerSelectionConfig;
  stats: { rows: Pick<ReadonlySet<string>, 'has'> };
}
type Execute = Awaited<ReturnType<BuyerExecutionFactory>>['execute'];

interface IndexReader {
  baseUrl: string;
  https?: boolean;
  auto?: boolean;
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

function shownText(
  { config }: RefusalContext,
  options: BuyerStartupOptions,
  rejection: PinnedRejection,
  request: Request,
): string | undefined {
  const configured = config.sellers.length > 0;
  const limited = (asked: Request) =>
    asked.maxAtomic === '0' && config.request.maxAtomic !== '0';
  if (rejection === PINNED_REJECTIONS.MODEL && configured) return undefined;
  if (rejection === PINNED_REJECTIONS.MAXIMUM && limited(request))
    return undefined;
  const inFile =
    configured ||
    !config.discovery?.open ||
    options.pinnedNodeId === undefined ||
    config.filePinned === true;
  if (rejection !== PINNED_REJECTIONS.PRICE || !inFile) return TEXTS[rejection];
  return limited(automaticRequest(config, request))
    ? undefined
    : CONFIGURED_PRICE;
}

interface Lookup {
  fetch: DiscoveryFetch;
  now: () => number;
}
interface Seen {
  answered: boolean;
}
interface Asked {
  failure?: SellerFailure;
}

function refusalReason(
  { config, stats }: RefusalContext,
  options: BuyerStartupOptions,
  { fetch, now }: Lookup,
  seen: Seen,
) {
  const met = async (pinned: string) =>
    seen.answered ||
    config.sellers.some((seller) => seller.nodeId === pinned) ||
    stats.rows.has(pinned) ||
    ((await options.readListings?.()) ?? []).some(
      (listing) => listing.nodeId === pinned,
    );
  return async (
    pinned: string,
    { decision }: FreeSelectionFailure,
    request: Request,
    signal: AbortSignal,
    asked: Asked | undefined,
  ): Promise<PinnedRejection | undefined> => {
    if ('pinned' in decision && decision.pinned)
      return pinnedRejection(request, decision.pinned, now());
    const failure = asked?.failure;
    if (failure) return silent(failure) ? PINNED_REJECTIONS.OFFLINE : undefined;
    if (!config.discovery) return undefined;
    const lookup = AbortSignal.timeout(LOOKUP.timeoutMs);
    return indexedRejection(
      config,
      request,
      pinned,
      {
        baseUrl: config.discovery.baseUrl,
        ...discoveryFeed(config.discovery),
        fetch,
        now,
        signal: AbortSignal.any([signal, lookup]),
      },
      () => met(pinned),
    );
  };
}

export function pinnedRefusals(
  prepared: RefusalContext,
  options: BuyerStartupOptions,
  fetch: DiscoveryFetch = globalThis.fetch,
  now: () => number = Date.now,
) {
  const { config } = prepared;
  const nodeId = config.pinnedNodeId;
  const question = new AsyncLocalStorage<Asked>();
  const seen: Seen = { answered: false };
  const reason = refusalReason(prepared, options, { fetch, now }, seen);
  const noteSellerFailure = (failure: SellerFailure) => {
    const asked = question.getStore();
    if (asked && failure.nodeId === nodeId) asked.failure = failure;
  };
  const onSellerFailure = (failure: SellerFailure) => {
    noteSellerFailure(failure);
    return options.onSellerFailure?.(failure);
  };
  const explain = async (
    error: unknown,
    request: Request,
    signal: AbortSignal,
  ): Promise<unknown> => {
    if (
      nodeId === undefined ||
      !(error instanceof FreeSelectionFailure) ||
      error.decision.code !== SELLER_SELECTION_CODES.PINNED_REJECTED
    )
      return error;
    const found = await reason(
      nodeId,
      error,
      request,
      signal,
      question.getStore(),
    ).catch(() => undefined);
    const text = found && shownText(prepared, options, found, request);
    return text
      ? new FreeSelectionFailure(error.decision, error.retryAt, text)
      : error;
  };
  const explainRefusal = <Result>(
    run: () => Promise<Result>,
    signal: AbortSignal,
    request: Request = config.request,
  ): Promise<Result> =>
    question.run({}, async () => {
      try {
        const result = await run();
        seen.answered ||= !pinnedFallback(config);
        return result;
      } catch (error) {
        throw await explain(error, request, signal);
      }
    });
  const explained =
    (execute: Execute): Execute =>
    (...input) => {
      const [, signal, , model] = input;
      const request = routedRequest(config.request, model);
      return explainRefusal(() => execute(...input), signal, request);
    };
  return {
    options: { ...options, onSellerFailure, noteSellerFailure, explainRefusal },
    explained,
  };
}
