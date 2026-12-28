import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  FILE_MODES,
  homeLayout,
  ROLE_KEY_FILES,
  rolePathIn,
} from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { DEVNET, MAINNET_USDC } from '@gyblos/config/network';
import {
  createMerchantBuyer,
  createMerchantSeller,
  openMerchantRuntime,
} from '@gyblos/gateway/merchant-runtime';
import { setupRole } from '@gyblos/node/roles';
import { createBatchBuyer } from '@gyblos/payments-upto/batch-session';
import {
  OPENING_STATUS,
  SESSION_CODES,
  SESSION_STATES,
  type OpeningStatus,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { backends, managedRig, pair } from './support/gateway-merchant-runtime';

void test('the native seller recovers only an unfinished whole-batch invoice after a crash', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  await rig.open();
  const request = rig.request(1);
  const peer = rig.terms.buyerNodeId;
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, peer);
  assert.equal(await rig.seller().recoverBill?.(request.requestId), undefined);
  const issued = await rig.seller().finish(request.requestId, '40');
  await rig.restart();
  const seller = rig.seller();
  const recovered = await seller.recoverBill?.(request.requestId);
  assert.deepEqual(recovered, issued);
  assert.ok(recovered);
  recovered.chargedAtomic = '999';
  assert.deepEqual(await seller.recoverBill?.(request.requestId), issued);
  assert.equal(await seller.recoverBill?.(rig.request(2).requestId), undefined);
  await assert.rejects(seller.finish(request.requestId, '41'), {
    code: SESSION_CODES.BINDING,
  });
  const approved = await rig.buyer.approve(issued, '40');
  await seller.accept(issued, approved, peer);
  assert.equal(await seller.recoverBill?.(request.requestId), undefined);
  await rig.buyer.acknowledge(request.requestId);
  assert.equal((await seller.close()).chargedAtomic, '40');
});

void test('merchant endpoints recover the same channel after restart and verify closure independently', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  let current = await pair(rig);
  t.after(() => current.dispose());
  assert.equal(current.seller.snapshot(), undefined);
  assert.throws(() => current.seller.active(), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  const original = await current.buyer.open(current.seller.open);
  assert.equal(original.state, SESSION_STATES.OPEN);
  assert.equal(original.cumulativeAtomic, '0');
  assert.deepEqual(rig.calls, ['deposit']);
  const invoice = rig.request(1);
  await current.buyer.buyer.begin(invoice);
  await current.seller.active().reserve(invoice, rig.terms.buyerNodeId);
  const bill = await current.seller.active().finish(invoice.requestId, '89');
  const voucher = await current.buyer.buyer.approve(bill, '89');
  await current.seller.active().accept(bill, voucher, rig.terms.buyerNodeId);
  await current.dispose();
  current = await pair(rig);
  const merchant = current.buyer.buyer;
  assert.equal(
    current.seller.active().snapshot().channelId,
    original.channelId,
  );
  assert.deepEqual(await merchant.recoverApproval(), { bill, voucher });
  await assert.rejects(merchant.begin(rig.request(2)), {
    code: SESSION_CODES.BUSY,
  });
  await current.seller.active().accept(bill, voucher, rig.terms.buyerNodeId);
  await merchant.acknowledge(invoice.requestId);
  const reopened = await current.buyer.open(current.seller.open);
  assert.equal(reopened.channelId, original.channelId);
  assert.equal(reopened.cumulativeAtomic, '89');
  assert.deepEqual(rig.calls, ['deposit']);
  const closed = await current.seller.close();
  assert.equal(closed.chargedAtomic, '89');
  rig.confirmed(false);
  assert.equal(await current.buyer.reconcile(), undefined);
  rig.confirmed(true);
  assert.deepEqual(await current.buyer.reconcile(), closed);
  assert.equal(merchant.snapshot().state, SESSION_STATES.CLOSED);
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
});

void test('merchant terms are bounded by operator policy and the durable generation', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  const { buyer } = backends(rig);
  const common = { backend: buyer, terms: rig.terms, now: rig.now };
  let created = 0;
  const observed = {
    ...buyer,
    create: async (terms: PaymentSessionTerms) => {
      created++;
      return buyer.create(terms);
    },
  };
  for (const change of [
    { network: DEVNET },
    { mint: rig.terms.owner },
    { buyerNodeId: rig.terms.sellerNodeId },
    { treasury: rig.terms.authorizer },
    { protocolFeeBps: 0 },
    { expiresAt: rig.now() + 10 },
    { expiresAt: rig.now() + BATCH_SESSION_DEFAULTS.maxLifetimeMs },
    { withdrawDelaySeconds: 1 },
    { depositAtomic: '1000001' },
    { depositAtomic: '9999' },
  ])
    await assert.rejects(
      createMerchantBuyer({
        ...common,
        backend: observed,
        terms: { ...rig.terms, ...change },
      }),
    );
  assert.equal(created, 0);
  const current = await pair(rig);
  await current.buyer.open(current.seller.open);
  await current.dispose();
  await assert.rejects(
    createMerchantBuyer({
      ...common,
      backend: observed,
      terms: { ...rig.terms, expiresAt: rig.terms.expiresAt + 1 },
    }),
  );
  assert.equal(created, 0);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('merchant startup requires a dedicated private absolute home and an enabled role', async () => {
  const rig = await managedRig();
  await rig.dispose();
  const options = {
    GATEWAY_MERCHANT_ROLE: 'buyer',
    GATEWAY_MERCHANT_HOME: rig.root,
    GATEWAY_MERCHANT_TERMS: JSON.stringify({
      ...rig.terms,
      expiresAt: Date.now() + 3_600_000,
    }),
  };
  for (const change of [
    { GATEWAY_MERCHANT_ROLE: 'other' },
    { GATEWAY_MERCHANT_HOME: '' },
    { GATEWAY_MERCHANT_HOME: 'relative' },
    { GATEWAY_MERCHANT_TERMS: '[]' },
    { GATEWAY_MERCHANT_TERMS: 'secret-canary' },
    { GYBLOS_HOME: rig.root },
    { GATEWAY_MERCHANT_HOME: join(rig.root, 'missing') },
  ])
    await assert.rejects(
      openMerchantRuntime({ ...options, ...change }),
      (error) => {
        assert.ok(error instanceof Error);
        assert.ok(!error.message.includes('secret-canary'));
        assert.ok(!error.message.includes(rig.root));
        return true;
      },
    );
  assert.deepEqual(rig.calls, []);
});

void test('a rejected opening preserves its native journal and cannot invent free capacity', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  const configs = backends(rig);
  const common = { terms: rig.terms, now: rig.now };
  const short = await createMerchantBuyer({
    ...common,
    backend: { ...configs.buyer, availableBalance: async () => '1' },
  });
  await assert.rejects(
    short.open(async () => assert.fail('unexpected deposit')),
    { code: SESSION_CODES.LIMIT },
  );
  await short.dispose();
  assert.deepEqual(rig.calls, []);
  const current = await pair(rig);
  t.after(() => current.dispose());
  await assert.rejects(
    current.buyer.open(async (payload) => ({
      ...(await current.seller.open(payload)),
      cumulativeAtomic: '1',
    })),
    { code: SESSION_CODES.BINDING },
  );
  assert.deepEqual(rig.calls, ['deposit']);
  const snapshot = await current.buyer.open(current.seller.open);
  assert.equal(
    snapshot.channelId,
    current.seller.active().snapshot().channelId,
  );
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('lazy seller opening is exclusive and survives a failed first proof', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  const { seller } = backends(rig);
  let attempts = 0;
  const wrapped = await createMerchantSeller({
    terms: rig.terms,
    now: rig.now,
    backend: {
      ...seller,
      create: async (terms, payload) => {
        attempts++;
        assert.ok(payload);
        if (attempts === 1) throw Error('synthetic refusal');
        return seller.create(terms, payload);
      },
    },
  });
  t.after(() => wrapped.dispose());
  const buyer = await createBatchBuyer(rig.buyerOptions);
  t.after(() => buyer.dispose());
  const payload = await buyer.open();
  await assert.rejects(wrapped.open(payload));
  assert.equal(wrapped.snapshot(), undefined);
  const attemptsTogether = await Promise.allSettled([
    wrapped.open(payload),
    wrapped.open(payload),
  ]);
  assert.ok(attemptsTogether.some((result) => result.status === 'fulfilled'));
  assert.equal(attempts, 2);
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('a dedicated seller runtime locks one private home, never loads owner or buyer credentials and can reopen', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-merchant-role-'));
  const before = process.env.GYBLOS_HOME;
  const beforeRpc = process.env.GYBLOS_RPC_URL;
  t.after(() => {
    if (before) process.env.GYBLOS_HOME = before;
    else delete process.env.GYBLOS_HOME;
    if (beforeRpc) process.env.GYBLOS_RPC_URL = beforeRpc;
    else delete process.env.GYBLOS_RPC_URL;
  });
  process.env.GYBLOS_HOME = root;
  process.env.GYBLOS_RPC_URL = 'https://rpc.example.invalid';
  const role = 'seller';
  await mkdir(homeLayout(process.env).roles.seller, {
    mode: FILE_MODES.privateDirectory,
  });
  const config = await setupRole({ role, mint: MAINNET_USDC });
  assert.ok(config.role === role && config.authorizer);
  await rename(
    rolePathIn(process.env, role, ROLE_KEY_FILES.owner),
    join(root, 'offline-payout'),
  );
  const rig = await managedRig();
  await rig.dispose();
  const terms = {
    ...rig.terms,
    feePayer: config.facilitator,
    authorizer: config.authorizer,
    owner: config.owner,
    payTo: config.payTo,
    sellerNodeId: config.nodeId,
    expiresAt: Date.now() + 3_600_000,
  };
  const options = {
    GATEWAY_MERCHANT_ROLE: role,
    GATEWAY_MERCHANT_HOME: root,
    GATEWAY_MERCHANT_TERMS: JSON.stringify(terms),
  };
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('unexpected fetch'),
  );
  const open = () => openMerchantRuntime(options);
  const runtime = await open();
  assert.equal(runtime.role, role);
  assert.equal(runtime.snapshot(), undefined);
  assert.equal(runtime.terms.sellerNodeId, config.nodeId);
  assert.ok(
    runtime.journalPath.startsWith(homeLayout(process.env).roles.seller),
  );
  await assert.rejects(open());
  await runtime.dispose();
  const next = await open();
  await next.dispose();
  await assert.rejects(
    openMerchantRuntime({ ...options, GATEWAY_MERCHANT_ROLE: 'buyer' }),
  );
  await assert.rejects(
    openMerchantRuntime({
      ...options,
      GATEWAY_MERCHANT_TERMS: JSON.stringify({
        ...terms,
        sellerNodeId: rig.terms.sellerNodeId,
      }),
    }),
  );
});

void test('unknown opening evidence holds the same deposit and only finalized proof permits use', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  const { buyer, seller } = backends(rig);
  let status: OpeningStatus = OPENING_STATUS.ABSENT;
  const common = { terms: rig.terms, now: rig.now };
  const payer = await createMerchantBuyer({
    ...common,
    backend: {
      ...buyer,
      create: (terms) =>
        createBatchBuyer({
          ...rig.buyerOptions,
          terms,
          openingStatus: async () => status,
        }),
    },
  });
  t.after(() => payer.dispose());
  const payee = await createMerchantSeller({ ...common, backend: seller });
  t.after(() => payee.dispose());
  await assert.rejects(payer.open(payee.open), {
    code: SESSION_CODES.OPENING_ABSENT,
  });
  assert.ok(payer.buyer.openingRecovery?.pending());
  await assert.rejects(payer.buyer.begin(rig.request(1)), {
    code: SESSION_CODES.UNVERIFIED,
  });
  status = OPENING_STATUS.PRESENT;
  await payer.open(payee.open);
  assert.equal(payer.buyer.openingRecovery?.pending(), false);
  assert.deepEqual(rig.calls, ['deposit']);
  await payer.buyer.begin(rig.request(1));
  assert.equal(payer.buyer.snapshot().reservedAtomic, '200');
});

void test('an expired restored seller can settle while new use stays closed', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  const first = await pair(rig);
  await first.buyer.open(first.seller.open);
  await first.dispose();
  rig.time(rig.terms.expiresAt + 1);
  const resumed = await pair(rig);
  t.after(() => resumed.dispose());
  await assert.rejects(resumed.buyer.open(resumed.seller.open), {
    code: SESSION_CODES.CLOSED,
  });
  assert.equal(
    (await resumed.seller.close()).refundedAtomic,
    rig.terms.depositAtomic,
  );
  assert.equal((await resumed.buyer.reconcile())?.chargedAtomic, '0');
  assert.deepEqual(rig.calls, ['deposit', 'refund']);
});
void test('interrupting a stalled seller handshake preserves the same signed opening', async (t) => {
  const rig = await managedRig();
  await rig.dispose();
  const current = await pair(rig);
  t.after(() => current.dispose());
  const stop = new AbortController();
  let channel = '';
  await assert.rejects(
    current.buyer.open(async (payload) => {
      channel = (await current.seller.open(payload)).channelId;
      stop.abort();
      await delay(100);
      throw Error('transport outlived cancellation');
    }, stop.signal),
    { name: 'AbortError' },
  );
  assert.ok(channel);
  await assert.rejects(current.buyer.buyer.begin(rig.request(1)), {
    code: SESSION_CODES.UNVERIFIED,
  });
  const resumed = await current.buyer.open(current.seller.open);
  assert.equal(resumed.channelId, channel);
  assert.deepEqual(rig.calls, ['deposit']);
});
