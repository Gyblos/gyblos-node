// Supplies fresh signed reference prices to the shared router; no fallback trust or financial operation.
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import {
  acceptsLevel,
  type SellerRequest,
} from '@gyblos/core/seller-selection';
import {
  createBuyerRouter,
  UnsentSellerBusyError,
  type BuyerRoutePorts,
  type BuyerRouteScope,
} from '@gyblos/node/buyer-routing';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { CONTROL_CODES, P2P_ROLES } from '@gyblos/protocol/constants';
import type {
  PublicCatalogV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import { supportsBaseProfile } from '@gyblos/protocol/public-v2';
import { sellerWaitMs } from '@gyblos/transport-iroh/control-refusal';

import type { KeyReviewState } from './api-key-follow-up';
import {
  connectFreeControl,
  SellerRefusal,
  staleSellerCatalog,
} from './control';
import { FreeSelectionFailure } from './free-execution';
import type { BuyerExecutionFactory } from './free-startup';
import { verifyBuyerIdentity } from './identity';
import { verifiedSeller } from './selection';
import { choiceCeilings } from './session-seller-choice';

type Context = Parameters<BuyerExecutionFactory>[0];
export interface RequestScope extends BuyerRouteScope {
  request: SellerRequest;
}

export function routeScope(
  request: SellerRequest,
  priceCeilings?: TokenPricesV2,
): RequestScope {
  const { selection, network, asset } = request;
  return {
    key: JSON.stringify([
      selection.modelId,
      selection.variant,
      selection.quantization,
      network,
      asset,
    ]),
    request,
    priceCeilings,
  };
}
export function chosenScope(
  request: SellerRequest,
  chosenPrices: boolean | undefined,
  choice: BuyerSellerChoice | undefined,
): RequestScope {
  return {
    ...routeScope(request, choiceCeilings(chosenPrices, choice)),
    nodeId: choice?.nodeId,
  };
}

// The prices a current signed catalog lists for exactly this request's listing, else none.
export function referencePrices(
  catalog: Pick<PublicCatalogV2, 'models' | 'expiresAt'>,
  wanted: SellerRequest | undefined,
  now: number,
): TokenPricesV2 | undefined {
  if (!wanted || catalog.expiresAt <= now) return undefined;
  const listing = catalog.models.find(
    (model) =>
      supportsBaseProfile(model) &&
      model.modelId === wanted.selection.modelId &&
      model.variant === wanted.selection.variant &&
      model.quantization === wanted.selection.quantization &&
      model.reasoning.some((level) => acceptsLevel(wanted, level)) &&
      model.pricing.network === wanted.network &&
      model.pricing.asset === wanted.asset,
  );
  return listing
    ? {
        inputAtomicPerMtok: listing.pricing.inputAtomicPerMtok,
        outputAtomicPerMtok: listing.pricing.outputAtomicPerMtok,
      }
    : undefined;
}
export function sellerDoubts(
  manager: { unresolved(nodeId: string): Promise<boolean> },
  state: KeyReviewState,
) {
  const keyInReview = async (nodeId: string) =>
    (await state.keysBlocked?.(nodeId)) === true;
  return async (nodeId: string) => {
    if (await manager.unresolved(nodeId)) return true;
    if (!(await keyInReview(nodeId))) return false;
    await state.reviewKeys?.();
    return keyInReview(nodeId);
  };
}
export function doubtfulWithKeys(
  manager: { doubtful(): Promise<string[]> },
  state: KeyReviewState,
) {
  return async () => [
    ...(await manager.doubtful()),
    ...(state.keySellers?.() ?? []),
  ];
}
export function reviewedSelection<T>(
  select: BuyerRoutePorts<T>['select'],
  sellers: (() => Promise<string[]>) | undefined,
  unresolved: (nodeId: string) => Promise<boolean>,
): Pick<BuyerRoutePorts<T>, 'select'> & { doubtful?: typeof sellers } {
  if (!sellers) return { select };
  let doubts: string[] = [];
  let othersFailed: { error: unknown } | undefined;
  let reviewed = false;
  let cleared = false;
  const settled = async (nodeId: string) => {
    if (await unresolved(nodeId)) sessionFail(SESSION_CODES.UNVERIFIED);
  };
  return {
    async doubtful() {
      othersFailed = undefined;
      return (doubts = await sellers());
    },
    async select(excluded, signal, policy) {
      const { pinnedNodeId, sellerBusy } = policy;
      const left = doubts.filter((nodeId) => !excluded.has(nodeId));
      const asked = left.filter((id) => !pinnedNodeId || id === pinnedNodeId);
      if (asked.length > 0 && othersFailed && !reviewed) {
        reviewed = !sellerBusy;
        const limit = sellerBusy
          ? BUYER_PAYMENT_REVIEW.busySellerMs
          : BUYER_PAYMENT_REVIEW.deadlineMs;
        cleared = await bounded(
          Promise.any(asked.map(settled)),
          AbortSignal.any([signal, AbortSignal.timeout(limit)]),
        ).then(
          () => true,
          () => false,
        );
        signal.throwIfAborted();
      }
      if (left.length > 0 && othersFailed && sellerBusy && !cleared)
        throw othersFailed.error;
      try {
        return await select(excluded, signal, policy);
      } catch (error) {
        othersFailed = left.length === 0 ? { error } : undefined;
        throw error;
      }
    },
  };
}
export function noCandidateLeft(error: unknown) {
  return error instanceof FreeSelectionFailure;
}
export function sessionRouter(
  context: Context,
  unresolved: (nodeId: string) => Promise<boolean>,
  pool?: { sharing(nodeId: string): boolean; windowSize(): number },
) {
  const { prepared, endpoint, relayOnly, role } = context;
  if (role.role !== P2P_ROLES.BUYER) return sessionFail();
  const buyer = role.buyer;
  return createBuyerRouter<RequestScope>({
    policy: parseBuyerRoutingPolicy(prepared.config.routing),
    pinnedNodeId: prepared.config.pinnedNodeId,
    priceCeilings: prepared.config.request.priceCeilings,
    unresolved,
    sharing: pool?.sharing,
    windowSize: pool?.windowSize,
    noCandidates: noCandidateLeft,
    reference: async (nodeId, signal, scope) => {
      const seller = prepared.config.sellers.find(
        (seller) => seller.nodeId === nodeId,
      );
      if (
        !seller ||
        !(await verifyBuyerIdentity(prepared.identity, seller, signal))
      )
        return undefined;
      const client = await connectFreeControl(
        seller,
        { endpoint, relayOnly, buyer },
        Date.now,
      );
      try {
        const known = await verifiedSeller(
          client,
          seller,
          Date.now,
          signal,
        ).catch((error: unknown) => {
          signal.throwIfAborted();
          if (
            sellerWaitMs(error) !== undefined ||
            staleSellerCatalog(error) ||
            (error instanceof SellerRefusal &&
              error.code === CONTROL_CODES.BUSY)
          )
            return undefined;
          throw error;
        });
        if (
          !known ||
          known.withdrawal ||
          !(await verifyBuyerIdentity(prepared.identity, seller, signal))
        )
          return undefined;
        if (prepared.discovery) {
          await prepared.discovery.observe(known, {
            allowOwnerChange: Boolean(prepared.identity),
          });
          if (
            !(await prepared.discovery.permits(
              seller.owner,
              seller.nodeId,
              known.presence!.catalogDigest,
              Date.now(),
            ))
          )
            return undefined;
        }
        signal.throwIfAborted();
        return referencePrices(known.catalog, scope?.request, Date.now());
      } finally {
        await client.close();
      }
    },
  });
}
export function pinnedBusy(nodeId: string): never {
  throw new UnsentSellerBusyError(nodeId, true);
}
