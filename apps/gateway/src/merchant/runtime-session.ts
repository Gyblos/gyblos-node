import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
  channelDepositInRange,
} from '@gyblos/config/batch-session';
import { MAINNET, MAINNET_USDC } from '@gyblos/config/network';
import {
  recordOpened,
  recoverBuyerOpening,
} from '@gyblos/node/merchant-backend';
import { bounded } from '@gyblos/node/operation';
import type {
  BuyerSessionBackend,
  SellerSessionBackend,
} from '@gyblos/node/session-backend';
import { checkChannelAuthority } from '@gyblos/node/session-policy';
import { canonicalJson } from '@gyblos/protocol';
import { matchBatchTerms } from '@gyblos/protocol/batch-channel';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
  type PaymentSessionTerms,
  type SessionBuyer,
  type SessionSeller,
  type SessionSnapshot,
} from '@gyblos/protocol/payment-session';

import { MERCHANT_BATCH } from './batch-constants';

interface Settings<Backend> {
  terms: PaymentSessionTerms;
  backend: Backend;
  now: () => number;
}

export function merchantTerms(value: unknown, now: number) {
  const terms = matchBatchTerms(value, value);
  if (
    terms.network !== MAINNET ||
    terms.mint !== MAINNET_USDC ||
    terms.owner !== terms.payTo ||
    terms.buyerNodeId === terms.sellerNodeId ||
    terms.withdrawDelaySeconds !==
      BATCH_SESSION_DEFAULTS.withdrawDelaySeconds ||
    !channelDepositInRange(BigInt(terms.depositAtomic))
  )
    return sessionFail(SESSION_CODES.BINDING);
  const distinct = [
    terms.buyer,
    terms.owner,
    terms.feePayer,
    terms.authorizer,
    terms.treasury,
  ];
  if (new Set(distinct).size !== distinct.length)
    return sessionFail(SESSION_CODES.BINDING);
  checkChannelAuthority(
    {
      depositAtomic: BUYER_SESSION_DEFAULT_POLICY.depositAtomic,
      lifetimeMs: BUYER_SESSION_DEFAULT_POLICY.lifetimeMs,
      withdrawDelaySeconds: BATCH_SESSION_DEFAULTS.withdrawDelaySeconds,
    },
    terms,
    now,
    terms.sellerNodeId,
  );
  return Object.freeze(terms);
}

function checkTime(terms: PaymentSessionTerms, now: number, created: boolean) {
  if (now >= terms.expiresAt) return sessionFail(SESSION_CODES.CLOSED);
  if (!created && terms.expiresAt - now < BATCH_SESSION_DEFAULTS.minLifetimeMs)
    return sessionFail(SESSION_CODES.LIMIT);
}

async function restore({
  terms,
  backend,
  now,
}: Settings<BuyerSessionBackend | SellerSessionBackend>) {
  const bound = merchantTerms(terms, now());
  const saved = await backend.inspect();
  if (saved) matchBatchTerms(saved.terms, bound);
  if (!saved?.snapshot.channelId) checkTime(bound, now(), false);
  return { bound, saved };
}

type SendOpening = (
  payload: string,
  signal: AbortSignal,
) => Promise<SessionSnapshot>;
async function establish(
  { terms, backend, now }: Settings<BuyerSessionBackend>,
  native: SessionBuyer,
  send: SendOpening,
  signal: AbortSignal,
) {
  let funding = !native.snapshot().channelId;
  const valid = () => {
    signal.throwIfAborted();
    const at = now();
    checkTime(terms, at, !!native.snapshot().channelId);
    if (funding && terms.expiresAt - at <= MERCHANT_BATCH.reservationMs)
      sessionFail(SESSION_CODES.LIMIT);
  };
  valid();
  if (funding) {
    const funds = await backend.availableBalance?.(terms, signal);
    if (funds == null || BigInt(funds) < BigInt(terms.depositAtomic))
      return sessionFail(SESSION_CODES.LIMIT);
  }
  const reply = await recoverBuyerOpening(
    native,
    async () => {
      const payload = await native.open(valid);
      valid();
      return () => {
        valid();
        return bounded(send(payload, signal), signal);
      };
    },
    async (current) => {
      current.throwIfAborted();
      funding = false;
      valid();
    },
    signal,
  );
  funding = false;
  valid();
  const actual = native.snapshot();
  if (
    actual.state !== SESSION_STATES.OPEN ||
    !actual.channelId ||
    canonicalJson(reply) !== canonicalJson(actual)
  )
    return sessionFail(SESSION_CODES.BINDING);
  await recordOpened(native);
  return actual;
}

export async function createMerchantBuyer(
  settings: Settings<BuyerSessionBackend>,
) {
  const { bound: terms, saved } = await restore(settings);
  const { backend, now } = settings;
  const native = await backend.create(terms);
  let ready = false;
  let closed = false;
  let opening: Promise<SessionSnapshot> | undefined;
  const buyer: SessionBuyer = {
    ...native,
    async begin(request) {
      if (closed || native.snapshot().state === SESSION_STATES.CLOSED)
        return sessionFail(SESSION_CODES.CLOSED);
      if (!ready)
        return sessionFail(
          saved?.pending ? SESSION_CODES.BUSY : SESSION_CODES.UNVERIFIED,
        );
      await native.begin(request);
    },
    async open() {
      return sessionFail(SESSION_CODES.BINDING);
    },
  };
  return {
    role: P2P_ROLES.BUYER,
    remainingMs: () => terms.expiresAt - now(),
    terms,
    buyer,
    async open(send: SendOpening, signal?: AbortSignal) {
      if (closed) return sessionFail(SESSION_CODES.CLOSED);
      if (opening) return sessionFail(SESSION_CODES.BUSY);
      ready = false;
      const timeout = AbortSignal.timeout(BATCH_SESSION_DEFAULTS.openMs);
      opening = establish(
        { terms, backend, now },
        native,
        send,
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      );
      try {
        const snapshot = await opening;
        ready = true;
        return snapshot;
      } finally {
        opening = undefined;
      }
    },
    async reconcile(signal?: AbortSignal) {
      if (closed) return sessionFail(SESSION_CODES.CLOSED);
      if (opening) return sessionFail(SESSION_CODES.BUSY);
      signal?.throwIfAborted();
      if (!native.snapshot().channelId) return undefined;
      return native.reconcile((id) => backend.observe(id, signal));
    },
    async dispose() {
      closed = true;
      await opening?.catch(() => undefined);
      await native.dispose();
    },
  };
}

export async function createMerchantSeller(
  settings: Settings<SellerSessionBackend>,
) {
  const { bound: terms, saved } = await restore(settings);
  const { backend, now } = settings;
  let current = saved && !saved.empty ? await backend.create(terms) : undefined;
  let opening: Promise<SessionSnapshot> | undefined;
  let closed = false;
  function active(): SessionSeller {
    if (closed) return sessionFail(SESSION_CODES.CLOSED);
    if (opening) return sessionFail(SESSION_CODES.BUSY);
    return current ?? sessionFail(SESSION_CODES.UNAVAILABLE);
  }
  async function prepare(payload: string) {
    checkTime(terms, now(), !!current?.snapshot().channelId);
    current ??= await backend.create(terms, payload);
    checkTime(terms, now(), !!current.snapshot().channelId);
    return current.open(payload);
  }
  return {
    role: P2P_ROLES.SELLER,
    remainingMs: () => terms.expiresAt - now(),
    terms,
    active,
    snapshot: () => current?.snapshot(),
    async open(payload: string) {
      if (closed) return sessionFail(SESSION_CODES.CLOSED);
      if (opening) return sessionFail(SESSION_CODES.BUSY);
      opening = prepare(payload);
      try {
        return await opening;
      } finally {
        opening = undefined;
      }
    },
    async close() {
      const service = active();
      if (service.snapshot().reservedAtomic !== '0')
        return sessionFail(SESSION_CODES.BUSY);
      return service.close();
    },
    async dispose() {
      closed = true;
      await opening?.catch(() => undefined);
      await current?.dispose();
    },
  };
}
