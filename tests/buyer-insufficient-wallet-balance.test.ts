import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER, PAID_BUYER_CODES } from '@gyblos/buyer/constants';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { HTTP_STATUS } from '@gyblos/config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import {
  InsufficientWalletBalanceError,
  type WalletBalanceShortfall,
} from '@gyblos/node/buyer-paid-error';
import {
  checkWalletBalance,
  createBuyerSessionManager,
} from '@gyblos/node/buyer-session';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import type {
  BatchBuyerBackend,
  BatchBuyerPool,
  BatchStoredSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { discoveryRun } from './support/buyer-discovery';
import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import { freeSellerFixture } from './support/free-seller';
import { multisellerLoopback } from './support/multiseller-session';

void test('a short wallet refuses a new channel before any deposit, prepare or seller dispatch', async (t) => {
  const fixture = await multisellerLoopback();
  t.after(() => fixture.close());
  const offer = fixture.offers[0]!;
  const quote = await offer.quote(1);
  const shortfall: WalletBalanceShortfall = {
    required_atomic: '10000',
    balance_atomic: '200',
    network: quote.offer.network,
    mint: quote.offer.mint,
    deposit_address: quote.offer.buyer,
  };
  let creates = 0;
  const backend: Partial<BatchBuyerBackend> = {
    availableBalance: async () => '200',
    create: async () => {
      creates++;
      return assert.fail('a deposit transaction was built');
    },
  };
  const buyer = createBuyerSessionManager({
    ...fixture.options,
    policy: {
      depositAtomic: '10000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    inspect: async () => undefined,
    backend: async () => backend as BatchBuyerBackend,
  });
  t.after(() => buyer.close());
  await assert.rejects(
    buyer.execute(quote, offer.input, new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof InsufficientWalletBalanceError);
      assert.equal(error.code, 'INSUFFICIENT_WALLET_BALANCE');
      assert.deepEqual(error.shortfall, shortfall);
      return true;
    },
  );
  assert.equal(creates, 0);
  assert.deepEqual(fixture.a.calls, []);
});

void test('a wallet holding exactly the deposit passes the pre-check and reaches channel creation', async (t) => {
  const fixture = await multisellerLoopback();
  t.after(() => fixture.close());
  const offer = fixture.offers[0]!;
  const quote = await offer.quote(1);
  let creates = 0;
  const backend: Partial<BatchBuyerBackend> = {
    availableBalance: async () => '10000',
    create: async () => {
      creates++;
      throw new Error('created');
    },
  };
  const buyer = createBuyerSessionManager({
    ...fixture.options,
    policy: {
      depositAtomic: '10000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    inspect: async () => undefined,
    backend: async () => backend as BatchBuyerBackend,
  });
  t.after(() => buyer.close());
  await assert.rejects(
    buyer.execute(quote, offer.input, new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal((error as Error).message, 'created');
      assert.ok(!(error instanceof InsufficientWalletBalanceError));
      return true;
    },
  );
  assert.equal(creates, 1);
});

void test('a short wallet classifies as a 402 neverSent refusal carrying the structured shortfall', () => {
  const shortfall: WalletBalanceShortfall = {
    required_atomic: '1000000',
    balance_atomic: '200000',
    network: 'solana:devnet',
    mint: 'mint',
    deposit_address: 'buyer',
  };
  const view = classifyPaidError(new InsufficientWalletBalanceError(shortfall));
  assert.equal(view?.code, PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE);
  assert.equal(view?.code, 'INSUFFICIENT_WALLET_BALANCE');
  assert.equal(view?.status, HTTP_STATUS.paymentRequired);
  assert.equal(view?.neverSent, true);
  assert.deepEqual(view?.wallet, shortfall);
});

void test('the endpoint answers INSUFFICIENT_WALLET_BALANCE with 402, x-should-retry false and the public shortfall fields', async (t) => {
  const source = await freeSellerFixture();
  const request = await source.request();
  const shortfall: WalletBalanceShortfall = {
    required_atomic: '1000000',
    balance_atomic: '200000',
    network: request.quote.offer.network,
    mint: request.quote.offer.mint,
    deposit_address: request.quote.offer.buyer,
  };
  const host = await startFreeBuyerHttp(
    async () => {
      throw new InsufficientWalletBalanceError(shortfall);
    },
    {
      selection: request.quote.offer.selection,
      maxTokens: request.quote.offer.maxTokens,
    },
    { port: 0, token: OPERATOR_TOKEN, classify: classifyPaidError },
  );
  t.after(host.close);
  const response = await operatorFetch(host.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model: request.quote.offer.selection.modelId,
      messages: request.input.messages,
    }),
  });
  assert.equal(response.status, HTTP_STATUS.paymentRequired);
  assert.equal(response.headers.get(FREE_BUYER.noRetryHeader), 'false');
  const body = (await response.json()) as {
    error: Record<string, unknown>;
  };
  assert.equal(body.error.code, 'INSUFFICIENT_WALLET_BALANCE');
  assert.equal(body.error[BUYER_API.NEVER_SENT_FIELD], true);
  assert.equal(body.error.required_atomic, shortfall.required_atomic);
  assert.equal(body.error.balance_atomic, shortfall.balance_atomic);
  assert.equal(body.error.network, shortfall.network);
  assert.equal(body.error.mint, shortfall.mint);
  assert.equal(body.error.deposit_address, shortfall.deposit_address);
  assert.deepEqual(Object.keys(body.error).sort(), [
    'balance_atomic',
    'code',
    'deposit_address',
    'gyblos_never_sent',
    'message',
    'mint',
    'network',
    'param',
    'required_atomic',
    'type',
  ]);
});

void test('pool mode: a short wallet refuses the fresh seller channel before PREPARE, allocate or any deposit', async (t) => {
  const fixture = await multisellerLoopback();
  t.after(() => fixture.close());
  const offer = fixture.offers[0]!;
  const quote = await offer.quote(1);
  let allocates = 0;
  const pool = {
    list: async () => [],
    allocate: async () => {
      allocates++;
      return assert.fail('a pool deposit was allocated');
    },
    begin: async () => {},
    resolve: async () => true,
    retiredLegacy: async () => undefined,
    backend: async () => ({
      inspect: async () => undefined,
      create: async () => assert.fail('a deposit transaction was built'),
      observe: async () => undefined,
    }),
    availableBalance: async () => '200',
    budget: async () => ({ committedAtomic: '0', availableAtomic: '20000' }),
    dispose: async () => {},
  };
  const buyer = createBuyerSessionPool({
    ...fixture.options,
    policy: {
      depositAtomic: '10000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    inspect: async () => [],
    pool: async () => pool as unknown as BatchBuyerPool,
  });
  t.after(() => buyer.close());
  await assert.rejects(
    buyer.execute(quote, offer.input, new AbortController().signal),
    (error: unknown) => {
      assert.ok(error instanceof InsufficientWalletBalanceError);
      assert.equal(error.shortfall.required_atomic, '10000');
      assert.equal(error.shortfall.balance_atomic, '200');
      assert.equal(error.shortfall.deposit_address, quote.offer.buyer);
      return true;
    },
  );
  assert.equal(allocates, 0);
  assert.deepEqual(fixture.a.calls, []);
});

void test('a short wallet stops a replacement opening before even the extended PREPARE reaches the seller', async (t) => {
  const fixture = await multisellerLoopback();
  t.after(() => fixture.close());
  const offer = fixture.offers[0]!;
  const quote = await offer.quote(1, { maxTokens: 500, maxAtomic: '10000' });
  const stored = {
    notCreated: true,
    pending: false,
    recoverable: false,
    terms: fixture.a.terms,
    snapshot: {
      expiresAt: fixture.a.terms.expiresAt,
      channelId: '',
      state: 'closed',
      cumulativeAtomic: '0',
      reservedAtomic: '0',
    },
    priorSpentAtomic: '0',
  } as unknown as BatchStoredSession;
  let creates = 0;
  const backend: Partial<BatchBuyerBackend> = {
    availableBalance: async () => '200',
    create: async () => {
      creates++;
      return assert.fail('a deposit transaction was built');
    },
  };
  const buyer = createBuyerSessionManager({
    ...fixture.options,
    policy: {
      depositAtomic: '10000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    inspect: async () => stored,
    backend: async () => backend as BatchBuyerBackend,
  });
  t.after(() => buyer.close());
  const bigInput = {
    messages: [{ role: 'user' as const, content: 'synthetic input' }],
    maxTokens: 200,
  };
  await assert.rejects(
    buyer.execute(
      quote,
      bigInput as unknown as Parameters<typeof buyer.execute>[1],
      new AbortController().signal,
    ),
    (error: unknown) => error instanceof InsufficientWalletBalanceError,
  );
  assert.equal(creates, 0);
  assert.deepEqual(fixture.a.calls, []);
});

void test('a renewal covered by the previous channel refundable is not an insufficient-balance refusal', async (t) => {
  const fixture = await multisellerLoopback();
  t.after(() => fixture.close());
  const terms = { ...fixture.a.terms, depositAtomic: '10000' };
  const backend = { availableBalance: async () => '9500' };
  const signal = new AbortController().signal;
  await checkWalletBalance(
    backend as unknown as BatchBuyerBackend,
    terms,
    signal,
    500n,
  );
  await assert.rejects(
    checkWalletBalance(backend as unknown as BatchBuyerBackend, terms, signal),
    InsufficientWalletBalanceError,
  );
});

void test('automatic channels off survives a config round trip and on stays the default', async (t) => {
  const run = await discoveryRun();
  t.after(() => run.wire.close());
  try {
    const off = {
      ...run.config,
      session: { ...run.config.session, automaticChannels: false },
    };
    assert.equal(
      parseBuyerSelectionConfig(
        parseBuyerConfigToml(serializeBuyerConfigDocument(off)),
      ).session?.automaticChannels,
      false,
    );
    assert.equal(
      parseBuyerSelectionConfig(
        parseBuyerConfigToml(serializeBuyerConfigDocument(run.config)),
      ).session?.automaticChannels,
      true,
    );
  } finally {
    await run.wire.close();
  }
});

void test('a malformed balance read never blocks or crashes the pre-check', async (t) => {
  const fixture = await multisellerLoopback();
  t.after(() => fixture.close());
  const offer = fixture.offers[0]!;
  const quote = await offer.quote(1);
  let creates = 0;
  const backend: Partial<BatchBuyerBackend> = {
    availableBalance: async () => 'not-a-number',
    create: async () => {
      creates++;
      throw new Error('created');
    },
  };
  const buyer = createBuyerSessionManager({
    ...fixture.options,
    policy: {
      depositAtomic: '10000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    inspect: async () => undefined,
    backend: async () => backend as BatchBuyerBackend,
  });
  t.after(() => buyer.close());
  await assert.rejects(
    buyer.execute(quote, offer.input, new AbortController().signal),
    (error: unknown) =>
      (error as Error).message === 'created' &&
      !(error instanceof InsufficientWalletBalanceError),
  );
  assert.equal(creates, 1);
});
