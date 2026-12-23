import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { reserveApiKey } from '@gyblos/buyer/api-key-execution';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import { paidRequote, requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import {
  desktopPermissions,
  sessionTransport,
  type SessionState,
} from '@gyblos/buyer/session-manager';
import { executePaidSession } from '@gyblos/buyer/session-startup-ports';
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
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { blockTestMeter, configureBlockEngine } from './batch-block-product';
import { policy } from './desktop-paid-chat';
import { multisellerLoopback } from './multiseller-session';

export const PRICE_ENDS = {
  BEFORE: 'before it leaves the buyer',
  ON_THE_WAY: 'on its way to the seller',
} as const;
export type PriceEnd = (typeof PRICE_ENDS)[keyof typeof PRICE_ENDS];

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
  const { code, neverSent } = view;
  const { message } = desktopBuyerFailure(
    { code, [BUYER_API.NEVER_SENT_FIELD]: neverSent },
    policy,
  );
  return { code, neverSent, message };
}

export async function endingPrice(
  t: TestContext,
  blocks: boolean,
  ends: PriceEnd[],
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
  let refused = false;
  const reach = () => {
    if (refused) throw new Error('synthetic connection refused');
  };
  const buyer = createBuyerSessionPool({
    ...f.options,
    ...permissions,
    endpoint: {
      ...f.options.endpoint,
      async connect(...args) {
        reach();
        const connection = await f.options.endpoint.connect(...args);
        return {
          ...connection,
          async openBi() {
            reach();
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
    },
    transport: {
      ...transport,
      beforeDispatch: (request) => {
        transport.beforeDispatch?.(request);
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
  await buyer.execute((await winner()).quote, offer.input, t.signal);
  asked = true;
  const ask = async (
    by: { intent?: string; permission?: BuyerApiKeyOperation } = {},
    select = () => winner(),
  ) => {
    const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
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
          t.signal,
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
      paidRequote(select, t.signal, false, buyer.unresolved),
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
