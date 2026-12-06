import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';

import { PROTOCOL_FEE } from '@gyblos/config';
import { batchSessionPathsIn } from '@gyblos/config/home-payments';
import { MAINNET_GYBLOS_TREASURY } from '@gyblos/config/network';
import { buyerQuestionDigest } from '@gyblos/node/buyer-question-digest';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import { startSellerSessions } from '@gyblos/node/seller-sessions';
import {
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { batchLoopback } from '../support/batch-loopback';
import { nativeVm } from '../support/paid-native-vm';
import { sessionNativeRpc } from '../support/session-native-rpc';

const LIFETIME_MS = 3_600_000;

async function nativePair(t: TestContext) {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const vm = await nativeVm(() => now, SOLANA_MAINNET_CAIP2, {
    treasury: MAINNET_GYBLOS_TREASURY,
    usdc: true,
  });
  const local = sessionNativeRpc(vm);
  const root = await mkdtemp(join(tmpdir(), 'gyb-grant-channel-'));
  const closers: (() => Promise<unknown>)[] = [];
  t.after(async () => {
    const failures: unknown[] = [];
    for (const close of closers.reverse())
      await close().catch((error: unknown) => failures.push(error));
    await rm(root, { recursive: true, force: true }).catch((error: unknown) =>
      failures.push(error),
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length)
      throw new AggregateError(failures, 'Native test teardown failed');
  });
  const environment = { GYBLOS_HOME: root };
  const opening = desktopOpening(environment);
  const terms = {
    buyer: vm.payer.address,
    buyerNodeId: '12'.repeat(32),
    owner: vm.seller.address,
    sellerNodeId: '34'.repeat(32),
    network: vm.network,
    mint: vm.mint.address,
    payTo: vm.seller.address,
    feePayer: vm.feePayer.address,
    authorizer: vm.authorizer.address,
    treasury: MAINNET_GYBLOS_TREASURY,
    protocolFeeBps: PROTOCOL_FEE.bps,
    depositAtomic: '20000',
    expiresAt: now + LIFETIME_MS,
    withdrawDelaySeconds: 900,
  };
  const buyerPaths = batchSessionPathsIn(environment, P2P_ROLES.BUYER);
  const common = {
    rpcUrl: 'http://127.0.0.1:9',
    rpc: local.rpc,
    now: () => now,
  };
  const buyerBackend = openBatchBuyerBackend({
    ...common,
    paths: buyerPaths,
    payer: vm.payer,
  });
  const offers = await batchOfferFixture(terms, vm.seller, () => now);
  const seller = await startSellerSessions({
    buyerNodeId: terms.buyerNodeId,
    backend: openBatchSellerBackend({
      ...common,
      paths: batchSessionPathsIn(environment, P2P_ROLES.SELLER),
      feePayer: vm.feePayer,
      authorizer: vm.authorizer,
      signer: vm.signer,
    }),
    owner: terms.owner,
    nodeId: terms.sellerNodeId,
    description: terms,
    offers: () => [offers.live],
    now: () => now,
  });
  closers.push(seller.close);
  const wire = await batchLoopback(seller.service, terms, false);
  closers.push(wire.close);
  const resolvePin = async (pin: string) => {
    const view = await opening.inspect();
    return view?.previousChannelId === pin && view.channelId
      ? view.channelId
      : pin;
  };
  let currentIntent: string | undefined;
  const start = (fundedChannelId?: string) =>
    createBuyerSessionManager({
      endpoint: wire.endpoint,
      destination: () => wire.destination,
      policy: {
        depositAtomic: '20000',
        lifetimeMs: LIFETIME_MS,
        withdrawDelaySeconds: 900,
        ...(fundedChannelId && { fundedChannelId }),
      },
      inspect: () => inspectBatchSession(buyerPaths),
      backend: async () => buyerBackend,
      meter: offers.meter,
      now: () => now,
      unresolved: async () => false,
      verify: async () => {},
      ...(fundedChannelId && {
        resolveFundedChannel: () => resolvePin(fundedChannelId),
        openingGrant: async () =>
          currentIntent ? opening.view(currentIntent) : undefined,
        beginOpening: async () =>
          currentIntent ? opening.begin(currentIntent) : false,
        beforeInference: async (_id, ref) => {
          if (!currentIntent) return;
          const view = await opening.view(currentIntent);
          await opening.consume(currentIntent, {
            ...ref,
            ...(view?.grant && {
              previousChannelId: view.grant.previousChannelId,
            }),
          });
        },
      }),
    });
  const signal = () => new AbortController().signal;
  const grant = (
    channelId: string,
    digest = buyerQuestionDigest(offers.input.messages, undefined),
  ) => ({
    previousChannelId: channelId,
    sellerNodeId: terms.sellerNodeId,
    owner: terms.owner,
    depositAtomic: '20000',
    lifetimeMs: LIFETIME_MS,
    perResponseMax: '1000',
    questionDigest: digest,
  });
  const first = start();
  closers.push(() => first.close());
  await first.execute(await offers.quote(1), offers.input, signal());
  const channelId = (await inspectBatchSession(buyerPaths))?.snapshot.channelId;
  assert.ok(channelId);
  await first.close();
  return {
    defer: (close: () => Promise<unknown>) => closers.push(close),
    vm,
    offers,
    opening,
    grant,
    channelId,
    root,
    signal,
    start,
    setIntent: (intent: string | undefined) => {
      currentIntent = intent;
    },
    advance: (ms: number) => {
      now += ms;
      vm.time(Math.floor(now / 1_000));
    },
  };
}

void test('an armed grant funds exactly one replacement for its bound question and the pin follows it across restart', async (t) => {
  const {
    defer,
    vm,
    offers,
    opening,
    grant,
    channelId,
    root,
    signal,
    start,
    setIntent,
    advance,
  } = await nativePair(t);
  const intent = randomUUID();
  let buyer = start(channelId);
  defer(() => buyer.close());
  await buyer.settle(signal());
  advance(1_000);
  await opening.arm(intent, grant(channelId));
  setIntent(intent);
  const sends = vm.sends();
  await buyer.execute(await offers.quote(2), offers.input, signal());
  setIntent(undefined);
  assert.equal(vm.sends(), sends + 1);
  assert.equal(offers.generations(), 2);
  const used = await opening.inspect();
  assert.equal(used?.state, 'used');
  assert.equal(used?.previousChannelId, channelId);
  const replacement = (
    await inspectBatchSession(
      batchSessionPathsIn({ GYBLOS_HOME: root }, P2P_ROLES.BUYER),
    )
  )?.snapshot.channelId;
  assert.ok(replacement);
  assert.notEqual(replacement, channelId);
  assert.equal(used?.channelId, replacement);
  const nextInput = {
    messages: [{ role: 'user', content: 'next synthetic input' }] as never,
    maxTokens: 10,
  };
  await buyer.execute(await offers.quote(3), nextInput, signal());
  assert.equal(vm.sends(), sends + 1);
  assert.equal(offers.generations(), 3);
  await buyer.close();
  buyer = start(channelId);
  defer(() => buyer.close());
  await buyer.execute(await offers.quote(5), nextInput, signal());
  assert.equal(vm.sends(), sends + 1);
  assert.equal(offers.generations(), 4);
});

void test('a grant bound to another question, seller or ceiling, or stuck opening, never funds a deposit', async (t) => {
  const {
    defer,
    vm,
    offers,
    opening,
    grant,
    channelId,
    signal,
    start,
    setIntent,
    advance,
  } = await nativePair(t);
  const intent = randomUUID();
  const buyer = start(channelId);
  defer(() => buyer.close());
  await buyer.settle(signal());
  advance(1_000);
  setIntent(intent);
  const sends = vm.sends();
  const otherDigest = buyerQuestionDigest(
    [{ role: 'user', content: 'another question' }] as never,
    undefined,
  );
  await opening.arm(intent, grant(channelId, otherDigest));
  await assert.rejects(
    buyer.execute(await offers.quote(2), offers.input, signal()),
    { code: SESSION_CODES.REPLACEMENT_REQUIRED },
  );
  await opening.arm(intent, {
    ...grant(channelId),
    sellerNodeId: '56'.repeat(32),
  });
  await assert.rejects(
    buyer.execute(await offers.quote(2), offers.input, signal()),
    { code: SESSION_CODES.REPLACEMENT_REQUIRED },
  );
  await opening.arm(intent, { ...grant(channelId), perResponseMax: '100' });
  await assert.rejects(
    buyer.execute(await offers.quote(2), offers.input, signal()),
    { code: SESSION_CODES.REPLACEMENT_REQUIRED },
  );
  await opening.arm(intent, grant(channelId));
  await opening.begin(intent);
  await assert.rejects(
    buyer.execute(await offers.quote(2), offers.input, signal()),
    { code: SESSION_CODES.REPLACEMENT_REQUIRED },
  );
  assert.equal(vm.sends(), sends);
  assert.equal(offers.generations(), 1);
});

void test('racing requests with one armed grant produce at most one deposit and one dispatch', async (t) => {
  const {
    defer,
    vm,
    offers,
    opening,
    grant,
    channelId,
    signal,
    start,
    setIntent,
    advance,
  } = await nativePair(t);
  const intent = randomUUID();
  const buyer = start(channelId);
  defer(() => buyer.close());
  await buyer.settle(signal());
  advance(1_000);
  await opening.arm(intent, grant(channelId));
  setIntent(intent);
  const sends = vm.sends();
  const results = await Promise.allSettled([
    buyer.execute(await offers.quote(2), offers.input, signal()),
    buyer.execute(await offers.quote(3), offers.input, signal()),
  ]);
  const fulfilled = results.filter((result) => result.status === 'fulfilled');
  assert.equal(fulfilled.length, 1);
  assert.equal(vm.sends(), sends + 1);
  assert.equal(offers.generations(), 2);
  assert.equal((await opening.inspect())?.state, 'used');
});
