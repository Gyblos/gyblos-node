import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { reserveApiKey } from '@gyblos/buyer/api-key-execution';
import { patientWait } from '@gyblos/buyer/busy-wait';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { paidRequote, requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import {
  desktopPermissions,
  sessionTransport,
  trustedQuote,
  type SessionState,
} from '@gyblos/buyer/session-manager';
import { executePaidSession } from '@gyblos/buyer/session-startup-ports';
import type { BuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { desktopBuyerFailure } from '@gyblos/desktop/buyer-error';
import {
  createBuyerApiKeys,
  type BuyerApiKeyOperation,
} from '@gyblos/node/buyer-api-keys';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  OPENING_STATUS,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { blockTestMeter, configureBlockEngine } from './batch-block-product';
import { policy } from './desktop-paid-chat';
import { multisellerLoopback } from './multiseller-session';

export const PRICE_ENDS = {
  BEFORE: 'before it leaves the buyer',
  ON_THE_WAY: 'on its way to the seller',
} as const;
export type PriceEnd = (typeof PRICE_ENDS)[keyof typeof PRICE_ENDS];
export const FAILS_AT = {
  CHECK: 'the last check of the seller',
  PERMISSION: 'the permission to send',
  CONNECTION: 'the connection',
} as const;
type FailurePoint = (typeof FAILS_AT)[keyof typeof FAILS_AT];

async function temporaryHome(t: TestContext) {
  const previous = process.env.GYBLOS_HOME;
  const home = await mkdtemp(join(tmpdir(), 'gyb-price-'));
  process.env.GYBLOS_HOME = home;
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  });
}

export function shown(error: unknown, dispatch?: ChatRequestDispatch) {
  const view = classifyPaidError(error, dispatch);
  assert.ok(view);
  const { code, neverSent, uncharged } = view;
  const { message } = desktopBuyerFailure(
    {
      code,
      [BUYER_API.NEVER_SENT_FIELD]: neverSent,
      [BUYER_API.UNCHARGED_FIELD]: uncharged,
    },
    policy,
  );
  return { code, neverSent, message };
}

export async function endingPrice(
  t: TestContext,
  blocks: boolean,
  ends: PriceEnd[],
  open = true,
  routing?: BuyerRoutingPolicy,
) {
  await temporaryHome(t);
  const f = await multisellerLoopback(
    '20000',
    undefined,
    undefined,
    undefined,
    undefined,
    blocks,
  );
  t.after(f.close);
  Object.assign(f.a.buyerOptions, {
    openingStatus: async () => OPENING_STATUS.PRESENT,
  });
  const offer = f.offers[0]!;
  if (blocks) configureBlockEngine(offer);
  const state: SessionState = {
    selections: new Map(),
    sending: new Map(),
    openingIntent: new AsyncLocalStorage(),
  };
  const permissions = desktopPermissions(state, true);
  const transport = sessionTransport(state, false);
  let asked = false;
  let left = ends;
  const dispatched: ((request: BatchChannelRequest) => void)[] = [];
  const end = (moment: PriceEnd) => {
    if (!asked || left[0] !== moment) return;
    left = left.slice(1);
    f.a.time(f.a.now() + 30_001);
  };
  let listed = true;
  const trusted = trustedQuote(
    {
      prepared: {
        config: { sellers: [{ nodeId: offer.base.nodeId }] },
        discovery: { admits: async () => listed },
      },
    } as unknown as Parameters<typeof trustedQuote>[0],
    state,
  );
  let last: BatchChannelRequest['method'] | undefined;
  let broken: { at: FailurePoint; fail: () => void } | undefined;
  let refused = false;
  const reach = (at: FailurePoint) => {
    if (refused && at === FAILS_AT.CONNECTION)
      throw new Error('synthetic connection refused');
    if (broken?.at !== at || last !== BATCH_METHODS.OPEN) return;
    const { fail } = broken;
    broken = undefined;
    fail();
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    ...permissions,
    verify: async (...quoted) => {
      await f.options.verify();
      reach(FAILS_AT.CHECK);
      if (asked) await trusted(...quoted);
    },
    endpoint: {
      ...f.options.endpoint,
      async connect(...args) {
        reach(FAILS_AT.CONNECTION);
        const connection = await f.options.endpoint.connect(...args);
        return {
          ...connection,
          async openBi() {
            reach(FAILS_AT.CONNECTION);
            return connection.openBi();
          },
        };
      },
    },
    unsentRelease: (id) => state.selections.get(id)?.permission?.releaseUnsent,
    credentialId: (id) => state.selections.get(id)?.permission?.keyId,
    stopping: (id) => state.selections.get(id)?.stopping,
    ...(blocks && { meter: blockTestMeter }),
    authorizeRequest: async (quote, signal) => {
      const permission = state.selections.get(
        quote.offer.requestId,
      )?.permission;
      await reserveApiKey(permission, quote, signal);
      return permission?.releaseUnsent;
    },
    beforeInference: async (...inference) => {
      await permissions.beforeInference(...inference);
      end(PRICE_ENDS.BEFORE);
      reach(FAILS_AT.PERMISSION);
    },
    transport: {
      ...transport,
      beforeDispatch: (request) => {
        transport.beforeDispatch?.(request);
        last = request.method;
        for (const each of dispatched) each(request);
        if (request.method === BATCH_METHODS.EXECUTE)
          end(PRICE_ENDS.ON_THE_WAY);
      },
    },
  });
  t.after(() => buyer.close());
  let quotes = -1;
  const winner = async (patch: Partial<SignedOfferV2['offer']> = {}) => {
    const quote = await offer.quote(++quotes + 1, patch);
    return { nodeId: quote.offer.nodeId, quote };
  };
  if (open) await buyer.execute((await winner()).quote, offer.input, t.signal);
  asked = true;
  const ask = async (
    by: {
      intent?: string;
      permission?: BuyerApiKeyOperation;
      signal?: AbortSignal;
      onWait?: () => void;
    } = {},
    select = () => winner(),
  ) => {
    const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
    const signal = by.signal ?? t.signal;
    const renewal = listingRenewal(
      undefined,
      patientWait({ routing }, undefined),
    );
    const answer = requotedPaidAttempt(
      (current, requoted) =>
        executePaidSession(
          {
            unresolved: buyer.unresolved,
            preflight: async () => {},
            checkChannel: async () => {},
            execute: buyer.execute,
          },
          state,
          current,
          offer.input,
          signal,
          undefined,
          () => {},
          by.permission,
          by.intent,
          undefined,
          dispatch,
          false,
          requoted,
        ),
      await winner(),
      paidRequote(select, signal, false, buyer.unresolved),
      undefined,
      (busy) => renewal.turn(busy, signal, { rest: by.onWait }),
    );
    return { dispatch, answer };
  };
  return {
    f,
    offer,
    state,
    ask,
    winner,
    onDispatch: (run: (request: BatchChannelRequest) => void) =>
      void dispatched.push(run),
    refuseConnections(value: boolean) {
      refused = value;
    },
    quotes: () => quotes,
    list(value: boolean) {
      listed = value;
    },
    breaks(at: FailurePoint, fail: () => void) {
      last = undefined;
      broken = { at, fail };
    },
    async armed() {
      const intent = randomUUID();
      await desktopOpening(process.env).arm(intent);
      return intent;
    },
    async key() {
      const { network, mint, buyer: payer } = f.a.terms;
      const keys = await createBuyerApiKeys({
        files: { read: async () => undefined, write: async () => {} },
        scope: { network, mint, payer },
      });
      t.after(() => keys.close());
      const { id } = await keys.create('Synthetic tools', '1000');
      return {
        operation: () => keys.operation(id),
        async state() {
          const { blocked, keys: rows } = await keys.snapshot();
          const { reservedAtomic, spentAtomic } = rows[0]!;
          return { blocked, reservedAtomic, spentAtomic };
        },
      };
    },
    async oneOpenChannel() {
      const [row, ...others] = await inspectBatchPool(f.paths);
      assert.deepEqual(others, []);
      assert.equal(row?.stored?.snapshot.state, SESSION_STATES.OPEN);
      assert.equal(row.stored.snapshot.reservedAtomic, '0');
      assert.deepEqual(f.a.calls, ['deposit']);
    },
  };
}

export const failure = (work: Promise<unknown>) =>
  work.then(
    () => assert.fail('the question was answered'),
    (error: unknown) => error,
  );
