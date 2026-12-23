// Runs the actual desktop HTTP client and buyer orchestrator over loopback with synthetic payment/engine ports.
import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES, PAID_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { DEVNET } from '@gyblos/config';
import { BuyerRoutingError } from '@gyblos/core/buyer-routing';
import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { DISCOVERY_ERROR_CODES, DiscoveryError } from '@gyblos/discovery-http';
import {
  InsufficientWalletBalanceError,
  PaidBuyerError,
  UnsentBalanceFreeingError,
} from '@gyblos/node/buyer-paid-error';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import {
  UnsentChannelRequestError,
  UnsentPausedSellerError,
} from '@gyblos/node/buyer-session';
import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { devnetClient } from './support/desktop-network';

void test('desktop routing refusals release only proven unsent reservations and never retry', async () => {
  for (const error of [
    new BuyerRoutingError(BUYER_ROUTING_CODES.BUSY),
    new BuyerRoutingError(BUYER_ROUTING_CODES.QUEUE_TIMEOUT),
    new Error('Synthetic uncertain failure'),
  ]) {
    let calls = 0;
    let saved: string | undefined;
    const budget = new X402Budget({
      read: async () => saved,
      write: async (value) => {
        saved = value;
      },
    });
    const host = await startFreeBuyerHttp(
      async () => {
        calls++;
        throw error;
      },
      {
        selection: { modelId: 'synthetic', variant: null, quantization: null },
        maxTokens: 10,
      },
      {
        port: 0,
        token: 'synthetic-loopback-bearer-token',
        classify: classifyPaidError,
        desktopPolicy: {
          network: DEVNET,
          mint: '11111111111111111111111111111111',
          payer: '11111111111111111111111111111111',
          maxAtomic: '100',
        },
      },
    );
    const client = devnetClient(budget);
    try {
      await client.connect(host.url, 'synthetic-loopback-bearer-token');
      await client.authorize('100');
      await assert.rejects(() =>
        client.send('refused-request', 'Synthetic question'),
      );
      const uncertain = !(error instanceof BuyerRoutingError);
      assert.equal((await budget.summary()).blocked, uncertain);
      assert.equal((await budget.summary()).spentAtomic, '0');
      if (uncertain)
        await assert.rejects(() =>
          client.send('blocked-request', 'Do not send'),
        );
      assert.equal(calls, 1);
    } finally {
      await client.close();
      await host.close();
    }
  }
});

const SELLER = '12'.repeat(32);
const lost = new PaymentSessionError(SESSION_CODES.UNVERIFIED);
const REFUSED = { asked: true, refused: true } as const;
const IN_DOUBT = { asked: true } as const;
const afterFree = (error: Error) => {
  const resends = delegatedFreeResends(true);
  resends.onResend?.(new FreeClientError(FREE_EXECUTION_CODES.BUSY, true));
  const ended = resends.selectionError(error);
  assert.ok(ended instanceof Error);
  return ended;
};
const THEN_FREE = { ...REFUSED, paid: false } as const;
for (const [error, state, blocked, code] of [
  [new UnsentSellerBusyError(SELLER), REFUSED, false, BUYER_ROUTING_CODES.BUSY],
  [
    new BuyerRoutingError(BUYER_ROUTING_CODES.QUEUE_TIMEOUT),
    REFUSED,
    false,
    BUYER_ROUTING_CODES.QUEUE_TIMEOUT,
  ],
  [
    new FreeSelectionFailure({
      ok: false,
      code: SELLER_SELECTION_CODES.NO_CANDIDATES,
    }),
    REFUSED,
    false,
    SELLER_SELECTION_CODES.NO_CANDIDATES,
  ],
  [
    new InsufficientWalletBalanceError({
      required_atomic: '10',
      balance_atomic: '1',
      network: DEVNET,
      mint: '11111111111111111111111111111111',
      deposit_address: '11111111111111111111111111111111',
    }),
    REFUSED,
    false,
    PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE,
  ],
  [
    new UnsentBalanceFreeingError(SELLER),
    REFUSED,
    false,
    SESSION_CODES.REQUEST_DECLINED,
  ],
  [
    new UnsentPausedSellerError(SELLER, lost),
    REFUSED,
    false,
    SESSION_CODES.REQUEST_DECLINED,
  ],
  [
    new UnsentChannelRequestError(SELLER, new Error('synthetic failure')),
    REFUSED,
    false,
    SESSION_CODES.UNAVAILABLE,
  ],
  [
    new UnsentChannelRequestError(
      SELLER,
      new BatchChannelError(SESSION_CODES.OPENING_RETURNED),
    ),
    REFUSED,
    false,
    SESSION_CODES.REQUEST_DECLINED,
  ],
  [
    new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED),
    REFUSED,
    true,
    PAID_BUYER_CODES.UNRESOLVED,
  ],
  [
    new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE),
    REFUSED,
    false,
    FREE_BUYER_CODES.UNAVAILABLE,
  ],
  [
    new FreeClientError(FREE_EXECUTION_CODES.LIMIT, false),
    REFUSED,
    false,
    undefined,
  ],
  [
    new DiscoveryError(DISCOVERY_ERROR_CODES.NETWORK),
    REFUSED,
    false,
    FREE_BUYER_CODES.UNAVAILABLE,
  ],
  [
    new DOMException('Request timed out', 'TimeoutError'),
    REFUSED,
    false,
    PAID_EXECUTION_CODES.TIMEOUT,
  ],
  [
    new DOMException('Request timed out', 'TimeoutError'),
    IN_DOUBT,
    true,
    PAID_EXECUTION_CODES.TIMEOUT,
  ],
  [
    new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE),
    IN_DOUBT,
    true,
    FREE_BUYER_CODES.UNAVAILABLE,
  ],
  [lost, REFUSED, true, SESSION_CODES.UNVERIFIED],
  [
    new DOMException('Request timed out', 'TimeoutError'),
    THEN_FREE,
    false,
    FREE_BUYER_CODES.TIMEOUT,
  ],
  [
    afterFree(new DiscoveryError(DISCOVERY_ERROR_CODES.NETWORK)),
    THEN_FREE,
    false,
    FREE_BUYER_CODES.INTERNAL,
  ],
  [
    afterFree(new UnsentBalanceFreeingError(SELLER)),
    THEN_FREE,
    false,
    SESSION_CODES.REQUEST_DECLINED,
  ],
  [
    afterFree(new PaidBuyerError(PAID_BUYER_CODES.UNRESOLVED)),
    THEN_FREE,
    true,
    PAID_BUYER_CODES.UNRESOLVED,
  ],
  [
    afterFree(new DiscoveryError(DISCOVERY_ERROR_CODES.NETWORK)),
    IN_DOUBT,
    true,
    FREE_BUYER_CODES.INTERNAL,
  ],
  [new Error('Synthetic uncertain failure'), IN_DOUBT, true, undefined],
] as const)
  void test(`a question that a seller received${'refused' in state ? ' and refused' : ''}${state === THEN_FREE ? ', that went on to a free seller' : ''} and that ends as ${error.name} ${code ?? ''} is never called unsent and ${blocked ? 'holds' : 'frees'} the desktop budget`, async (t) => {
    let calls = 0;
    let saved: string | undefined;
    const budget = new X402Budget({
      read: async () => saved,
      write: async (value) => {
        saved = value;
      },
    });
    const host = await startFreeBuyerHttp(
      async (_input, _signal, _onDelta, model) => {
        calls++;
        assert.ok(model?.dispatch);
        Object.assign(model.dispatch, {
          paid: true,
          dispatched: true,
          ...state,
        });
        throw error;
      },
      {
        selection: { modelId: 'synthetic', variant: null, quantization: null },
        maxTokens: 10,
      },
      {
        port: 0,
        token: 'synthetic-loopback-bearer-token',
        classify: classifyPaidError,
        desktopPolicy: {
          network: DEVNET,
          mint: '11111111111111111111111111111111',
          payer: '11111111111111111111111111111111',
          maxAtomic: '100',
        },
      },
    );
    const replies: Record<string, unknown>[] = [];
    const client = devnetClient(budget, async (...request) => {
      const response = await fetch(...request);
      if (!response.ok) replies.push((await response.clone().json()).error);
      return response;
    });
    t.after(async () => {
      await client.close();
      await host.close();
    });
    await client.connect(host.url, 'synthetic-loopback-bearer-token');
    await client.authorize('100');
    await assert.rejects(() => client.send('first', 'Synthetic question'));
    const [reply] = replies;
    assert.equal(reply?.[BUYER_API.NEVER_SENT_FIELD], false);
    assert.equal(reply[BUYER_API.UNCHARGED_FIELD], blocked ? undefined : true);
    if (code) assert.equal(reply.code, code);
    assert.doesNotMatch(String(reply.message), /not sent|nothing was sent/i);
    assert.equal((await budget.summary()).blocked, blocked);
    await assert.rejects(() => client.send('second', 'Synthetic question'));
    assert.equal(calls, blocked ? 1 : 2);
  });
