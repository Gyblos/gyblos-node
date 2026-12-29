// Queries one independently trusted seller, authenticating public snapshots and private quotes.
// Seller selection, payment admission and the buyer proxy are outside this client.
import { randomBytes } from 'node:crypto';

import type { Endpoint, EndpointAddr } from '@number0/iroh';

import { IPV6_LOOPBACK, LOCALHOST } from '@gyblos/config';
import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import {
  acceptControlQuote,
  catalogListing,
} from '@gyblos/core/control-quotes';
import {
  CONTROL_ACCESS_VERSION,
  CONTROL_CODES,
  CONTROL_LIMITS,
  CONTROL_METHODS,
  CONTROL_VERSION,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';
import { buildOfferQuery } from '@gyblos/protocol/control-requests';
import {
  matchControlResponse,
  parseControlResponse,
} from '@gyblos/protocol/control-response';
import type {
  ControlOfferParams,
  ControlQuery,
  SignedPublicV2,
} from '@gyblos/protocol/control-types';
import { ControlError, controlFail } from '@gyblos/protocol/control-validation';
import { validateOfferV2Time } from '@gyblos/protocol/offer-v2';
import { cachedInputRateV2 } from '@gyblos/protocol/pricing-v2';
import { verifyPromoCode } from '@gyblos/protocol/promo-code';
import {
  baseProfileSelection,
  catalogDigestV2,
  validatePublicV2Time,
  verifyPublicV2,
} from '@gyblos/protocol/public-v2';
import {
  createControlTransport,
  type ControlTransport,
} from '@gyblos/transport-iroh/control-client';
import { SellerBusyClose } from '@gyblos/transport-iroh/control-refusal';

import { BUYER_SELECTION } from './constants';
import type { StaticControlSeller } from './selection-config';

type AccessSource = () => string | undefined;
const negotiated = new WeakMap<AccessSource, Set<string>>();
export interface ControlSellerTrust {
  buyerAccessToken?: AccessSource;
  owner: string;
  nodeId: string;
  relayAllowed: (origin: string) => boolean;
  now?: () => number;
  promoCode?: string;
  onPromo?: (accepted: boolean) => void;
}
export async function scopedPromoCode(
  code: string | undefined,
  owner: string,
  now: number,
): Promise<string | undefined> {
  if (code === undefined) return undefined;
  try {
    await verifyPromoCode(code, owner, now);
    return code;
  } catch {
    return undefined;
  }
}
// A refusal the seller itself sent, as opposed to one this buyer raised while checking its answer.
export class SellerRefusal extends ControlError {}
class RenewedSellerCatalog extends ControlError {}
export function staleSellerCatalog(error: unknown) {
  return (
    error instanceof RenewedSellerCatalog ||
    (error instanceof SellerRefusal && error.code === CONTROL_CODES.STALE)
  );
}
function renewedSellerCatalog(error: unknown): never {
  if (error instanceof ControlError && error.code === CONTROL_CODES.STALE)
    throw new RenewedSellerCatalog(error.code);
  throw error;
}
function requestId() {
  return randomBytes(CONTROL_LIMITS.requestIdBytes).toString('hex');
}
class BuyerControlClient {
  private catalog: SignedPublicV2 | undefined;
  private presenceSequence = -1;
  private readonly now: () => number;
  constructor(
    private readonly transport: ControlTransport,
    private readonly trust: ControlSellerTrust,
  ) {
    this.now = trust.now ?? Date.now;
    if (transport.remoteNodeId !== trust.nodeId)
      return controlFail(CONTROL_CODES.POLICY);
  }
  private async exchange(query: ControlQuery, signal?: AbortSignal) {
    const source = this.trust.buyerAccessToken;
    if (query.method !== CONTROL_METHODS.OFFER || !source)
      return this.send(query, query, signal);
    const nodeId = this.trust.nodeId;
    const sellers = negotiated.get(source) ?? new Set<string>();
    negotiated.set(source, sellers);
    if (!sellers.has(nodeId)) {
      try {
        return await this.send(query, query, signal);
      } catch (error) {
        if (
          !(error instanceof SellerRefusal) ||
          error.code !== CONTROL_CODES.ACCESS_REQUIRED
        )
          throw error;
      }
      if (sellers.size >= BUYER_SELECTION.maxSellers) sellers.clear();
      sellers.add(nodeId);
    }
    if (signal?.aborted) return controlFail(CONTROL_CODES.CANCELLED);
    const accessToken = source();
    if (!accessToken) return controlFail(CONTROL_CODES.ACCESS_REQUIRED);
    const result = await this.send(
      query,
      {
        version: CONTROL_ACCESS_VERSION,
        requestId: query.requestId,
        query,
        accessToken,
      },
      signal,
    );
    if (
      result.method !== CONTROL_METHODS.OFFER ||
      !result.offer.offer.buyerAccess
    )
      return controlFail(CONTROL_CODES.POLICY);
    return result;
  }
  private async send(
    query: ControlQuery,
    frame: unknown,
    signal?: AbortSignal,
  ) {
    const value = await this.transport
      .exchange(frame, signal)
      .catch((error: unknown) => {
        if (error instanceof SellerBusyClose)
          throw new SellerRefusal(error.code);
        throw error;
      });
    const response = parseControlResponse(value);
    if (response.error && response.requestId === query.requestId)
      throw new SellerRefusal(response.error.code);
    return matchControlResponse(value, query);
  }
  async getCatalog(signal?: AbortSignal) {
    const result = await this.exchange(
      {
        version: CONTROL_VERSION,
        requestId: requestId(),
        method: CONTROL_METHODS.CATALOG,
        params: {},
      },
      signal,
    );
    if (result.method !== CONTROL_METHODS.CATALOG) return controlFail();
    const record = await verifyPublicV2(result.catalog, {
      ...this.trust,
      now: this.now(),
    });
    if (record.kind !== PUBLIC_RECORD_KINDS.CATALOG) return controlFail();
    validatePublicV2Time(record, this.now());
    if (this.catalog) {
      if (record.sequence < this.catalog.record.sequence)
        return controlFail(CONTROL_CODES.STALE);
      if (
        record.sequence === this.catalog.record.sequence &&
        (await catalogDigestV2(record)) !==
          (await catalogDigestV2(this.catalog.record))
      )
        return controlFail(CONTROL_CODES.STALE);
    }
    this.catalog = { record, signature: result.catalog.signature };
    return this.catalog;
  }
  // A catalog this buyer verified earlier from the same seller (selection-cache.ts), so a quote binds to
  // it without asking again. Checked like a fetched one; a seller that changed it refuses the quote.
  async useCatalog(signed: SignedPublicV2) {
    const record = await verifyPublicV2(signed, {
      ...this.trust,
      now: this.now(),
    });
    if (record.kind !== PUBLIC_RECORD_KINDS.CATALOG) return controlFail();
    validatePublicV2Time(record, this.now());
    this.catalog ??= { record, signature: signed.signature };
  }
  async getPresence(signal?: AbortSignal) {
    if (!this.catalog) await this.getCatalog(signal);
    const current = this.catalog!;
    if (current.record.kind !== PUBLIC_RECORD_KINDS.CATALOG)
      return controlFail();
    const result = await this.exchange(
      {
        version: CONTROL_VERSION,
        requestId: requestId(),
        method: CONTROL_METHODS.PRESENCE,
        params: {},
      },
      signal,
    );
    if (result.method !== CONTROL_METHODS.PRESENCE) return controlFail();
    const record = await verifyPublicV2(result.presence, {
      ...this.trust,
      now: this.now(),
      catalog: current.record,
    }).catch(renewedSellerCatalog);
    if (
      record.kind !== PUBLIC_RECORD_KINDS.PRESENCE ||
      record.sequence <= this.presenceSequence
    )
      return controlFail(CONTROL_CODES.STALE);
    validatePublicV2Time(record, this.now());
    this.presenceSequence = record.sequence;
    return { record, signature: result.presence.signature };
  }
  async requestOffer(
    params: Omit<ControlOfferParams, 'buyerNodeId' | 'catalogDigest'>,
    signal?: AbortSignal,
  ) {
    if (!this.catalog) await this.getCatalog(signal);
    const current = this.catalog!;
    if (current.record.kind !== PUBLIC_RECORD_KINDS.CATALOG)
      return controlFail();
    const listing = catalogListing(current.record, params.selection);
    if (!listing) return controlFail(CONTROL_CODES.MODEL);
    const selected = baseProfileSelection(listing);
    const { promoCode: _unsent, ...terms } = params;
    const scoped = await scopedPromoCode(
      this.trust.promoCode,
      this.trust.owner,
      this.now(),
    );
    const base = {
      ...selected,
      ...terms,
      buyerNodeId: this.transport.localNodeId,
      catalogDigest: await catalogDigestV2(current.record),
    };
    const { priceCeilings } = terms;
    const ordinary = {
      ...base,
      priceCeilings: {
        inputAtomicPerMtok: cachedInputRateV2(priceCeilings),
        outputAtomicPerMtok: priceCeilings.outputAtomicPerMtok,
      },
    };
    const quote = async (promoCode?: string, cache = true) => {
      const asked = cache ? base : ordinary;
      const query = buildOfferQuery(requestId(), asked, promoCode, cache);
      return this.accept(await this.exchange(query, signal), query, current);
    };
    const withCoupon = async (cache: boolean) => {
      const offer = await quote(scoped, cache);
      if (scoped !== undefined) this.trust.onPromo?.(true);
      return offer;
    };
    const refusal = (error: unknown) =>
      !signal?.aborted && error instanceof SellerRefusal && error.code;
    const withoutCoupon = async (error: unknown, cache: boolean) => {
      const code = refusal(error);
      const declined =
        code === CONTROL_CODES.POLICY || code === CONTROL_CODES.INVALID;
      if (scoped === undefined || !declined) throw error;
      const offer = await quote(undefined, cache);
      this.trust.onPromo?.(false);
      return offer;
    };
    try {
      return await withCoupon(true);
    } catch (error) {
      const invalid = refusal(error) === CONTROL_CODES.INVALID;
      if (invalid && priceCeilings.cachedInputAtomicPerMtok !== undefined)
        return withCoupon(false).catch((again: unknown) =>
          withoutCoupon(again, false),
        );
      const plain = !terms.options && !terms.longAnswer && !terms.longInput;
      if (invalid && scoped === undefined && plain)
        return quote(undefined, false);
      return withoutCoupon(error, !invalid);
    }
  }
  private async accept(
    result: Awaited<ReturnType<BuyerControlClient['exchange']>>,
    query: ControlQuery,
    current: SignedPublicV2,
  ) {
    if (result.method !== CONTROL_METHODS.OFFER) return controlFail();
    const offer = await acceptControlQuote(result.offer, query, {
      ...this.trust,
      now: this.now(),
      catalog: current,
    });
    validateOfferV2Time(offer, this.now());
    return result.offer;
  }
  close() {
    return this.transport.close();
  }
  async settled() {
    await this.transport.settled?.();
  }
}
export function createBuyerControlClient(
  transport: ControlTransport,
  trust: ControlSellerTrust,
) {
  return new BuyerControlClient(transport, { ...trust });
}
export async function connectBuyerControl(
  endpoint: Endpoint,
  remote: EndpointAddr,
  trust: ControlSellerTrust,
  relayOnly = false,
) {
  const { EndpointAddr } = await import('@number0/iroh');
  const relay = remote.relayUrl();
  if (
    remote.id().toString() !== trust.nodeId ||
    (relay && !trust.relayAllowed(relay))
  )
    return controlFail(CONTROL_CODES.POLICY);
  if (
    relayOnly &&
    (!relay ||
      endpoint
        .boundSockets()
        .some(
          (socket) =>
            !socket.startsWith(`${LOCALHOST}:`) &&
            !socket.startsWith(`${IPV6_LOOPBACK}:`),
        ))
  )
    return controlFail(CONTROL_CODES.POLICY);
  const address = new EndpointAddr(
    remote.id(),
    relay,
    relayOnly ? [] : remote.directAddresses(),
  );
  return createBuyerControlClient(
    createControlTransport(endpoint, address, trust.nodeId, {
      queryMs: CONTROL_CAPACITY.queryMs,
      relayOnly,
    }),
    trust,
  );
}
export async function connectFreeControl(
  seller: StaticControlSeller,
  options: {
    endpoint: Endpoint;
    buyer?: string;
    buyerAccessToken?: AccessSource;
    relayOnly: boolean;
    promoCode?: string;
    onPromo?: (nodeId: string, accepted: boolean) => void;
  },
  now: () => number,
) {
  const { relayAllowed, sellerAddress } = await import('./seller-address');
  const client = await connectBuyerControl(
    options.endpoint,
    sellerAddress(seller, options.relayOnly),
    {
      buyerAccessToken: options.buyerAccessToken,
      owner: seller.owner,
      nodeId: seller.nodeId,
      now,
      relayAllowed,
      ...(options.promoCode === undefined
        ? {}
        : { promoCode: options.promoCode }),
      onPromo: (accepted) => options.onPromo?.(seller.nodeId, accepted),
    },
    options.relayOnly,
  );
  return {
    getCatalog: (...args: Parameters<typeof client.getCatalog>) =>
      client.getCatalog(...args),
    getPresence: (...args: Parameters<typeof client.getPresence>) =>
      client.getPresence(...args),
    requestOffer: (...args: Parameters<typeof client.requestOffer>) =>
      client.requestOffer(...args),
    useCatalog: (...args: Parameters<typeof client.useCatalog>) =>
      client.useCatalog(...args),
    async close() {
      try {
        await client.close();
      } finally {
        await client.settled();
      }
    },
  };
}
