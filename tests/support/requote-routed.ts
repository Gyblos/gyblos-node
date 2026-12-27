import type { TestContext } from 'node:test';

import type { ListingGuard } from '@gyblos/buyer/confirmed-listing';
import {
  FreeSelectionFailure,
  type FreeBuyerDependencies,
} from '@gyblos/buyer/free-execution';
import type { ListingRenewal } from '@gyblos/buyer/listing-renewal';
import {
  questionDependencies,
  type OptionRefusals,
} from '@gyblos/buyer/option-refusals';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { refusals } from '@gyblos/buyer/session-retirement';
import { routePorts } from '@gyblos/buyer/session-startup-ports';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import { listingFitsBudget } from '@gyblos/core/seller-selection';
import type { BuyerRouteSelection } from '@gyblos/node/buyer-routing';
import { ROLE_CONFIG_SCHEMA_VERSION } from '@gyblos/node/constants';
import type { RoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';
import type { TelemetrySink } from '@gyblos/protocol/telemetry';

import { batchConversation, CONVERSATION_INPUT } from './batch-conversation';
import { selectionFixture } from './buyer-selection';
import { ceilings } from './requote-fixtures';

export type RoutedPorts = Parameters<typeof routePorts>[0];
type Setup = Awaited<ReturnType<typeof routeSetup>>;

type QuotePatch = Parameters<
  Awaited<ReturnType<typeof batchConversation>>['quote']
>[1];

export async function routeSetup(t: TestContext, secondPatch: QuotePatch = {}) {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const f = await batchConversation();
  t.after(f.close);
  const first = await f.quote(1);
  const second = await f.quote(2, secondPatch);
  const request = {
    ...run.config.request,
    maxTokens: 10,
    reasoning: REASONING_LEVELS.OFF,
    lowestReasoning: null,
    network: first.offer.network,
    asset: first.offer.mint,
    priceCeilings: ceilings,
  };
  const role: RoleConfig = {
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    rpcUrl: 'http://127.0.0.1:1',
    mint: first.offer.mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: '12'.repeat(32),
    role: P2P_ROLES.BUYER,
    buyer: first.offer.buyer,
  };
  const dependencies: FreeBuyerDependencies = {
    select: async () => ({ nodeId: first.offer.nodeId, quote: second }),
    execute: async () => {
      throw new Error('the free path is not used');
    },
  };
  return {
    run,
    first,
    second,
    nodeId: first.offer.nodeId,
    request,
    role,
    dependencies,
  };
}

function refuseAboveQuery(
  quote: Setup['second'],
  request: Setup['request'],
  route: BuyerRouteSelection,
) {
  const above = (atomic: string, bound: string) =>
    BigInt(atomic) > BigInt(bound);
  const maxAtomic = route.maxAtomic ?? request.maxAtomic;
  if (
    above(
      quote.offer.prices.inputAtomicPerMtok,
      route.priceCeilings.inputAtomicPerMtok,
    ) ||
    above(
      quote.offer.prices.outputAtomicPerMtok,
      route.priceCeilings.outputAtomicPerMtok,
    ) ||
    above(quote.offer.maxAtomic, maxAtomic) ||
    !listingFitsBudget(quote.offer.prices, route.priceCeilings, maxAtomic)
  )
    throw new FreeSelectionFailure({
      ok: false,
      code: SELLER_SELECTION_CODES.PINNED_REJECTED,
    });
}

export function portsFor(
  setup: Setup,
  manager: RoutedPorts['manager'],
  model: RoutedPorts['model'],
  state: SessionState,
  routes: Pick<
    BuyerRouteSelection,
    'pinnedNodeId' | 'waitingFor' | 'question'
  >[],
  options: {
    sellerPolicy?: boolean;
    listingGuard?: ListingGuard;
    sellers?: { nodeId: string; quote: Setup['second'] }[];
    telemetry?: TelemetrySink;
    rereadFails?: boolean;
    gapReads?: number;
    readError?: Error;
    renewal?: ListingRenewal;
    usable?: () => Promise<string[]>;
    input?: RoutedPorts['input'];
    question?: RoutedPorts['question'];
    optionRefusals?: OptionRefusals;
    onDelta?: RoutedPorts['onDelta'];
    retries?: RoutedPorts['retries'];
  } = {},
) {
  const { run, second, nodeId, request, role, dependencies } = setup;
  const rawSelect: RoutedPorts['select'] = async (excluded, _signal, route) => {
    routes.push(route);
    if (options.readError) options.renewal?.failed(options.readError);
    const gap = routes.length <= (options.gapReads ?? 0);
    if (gap) options.renewal?.reading().unlisted();
    if (gap || (options.rereadFails && routes.length > 1))
      throw new FreeSelectionFailure({
        ok: false,
        code: SELLER_SELECTION_CODES.NO_CANDIDATES,
      });
    if (options.sellers !== undefined) {
      const next = options.sellers.find(
        (seller) => !excluded.has(seller.nodeId),
      );
      if (next === undefined)
        throw new FreeSelectionFailure({
          ok: false,
          code: SELLER_SELECTION_CODES.NO_CANDIDATES,
        });
      return next;
    }
    if (options.sellerPolicy !== false)
      refuseAboveQuery(second, request, route);
    return { nodeId, quote: second };
  };
  return routePorts({
    context: {
      prepared: {
        config: {
          ...run.config,
          request,
          discovery: { ...run.config.discovery!, paidAuto: true as const },
        },
      },
      role,
      dependencies: questionDependencies({
        ...dependencies,
        optionRefusals: options.optionRefusals,
        ...(options.telemetry && {
          telemetry: {
            sink: options.telemetry,
            buyerNodeId: role.buyer,
            selection: request.selection,
          },
        }),
      }),
    },
    manager,
    state,
    request,
    input: options.input ?? CONVERSATION_INPUT,
    question: options.question,
    permission: undefined,
    onDelta: options.onDelta,
    model,
    onUnfit: () => {},
    retries: options.retries ?? delegatedFreeResends(false),
    long: refusals(state, {}, options.usable),
    listingGuard: options.listingGuard,
    renewal: options.renewal,
    select: rawSelect,
  });
}
