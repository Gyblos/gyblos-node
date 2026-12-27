import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import { autoFundingAvailable, FUNDING } from '@gyblos/desktop/funding-model';
import { switchingCredit } from '@gyblos/node/buyer-funding';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_POOL_REFUSAL } from '@gyblos/node/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { closedChannelRig } from './support/closed-channel';
import { refusedOpening } from './support/refused-opening';
import { observedSettlement } from './support/settlement-observation';
import { singleSlot } from './support/single-slot';

const { CONTINUE } = CHANNEL_WHEN_EXHAUSTED;

async function slot(t: TestContext, unconfirmed = false) {
  const rig = await closedChannelRig(t, 1);
  const { f, environment } = rig;
  const { terms } = f.a;
  if (unconfirmed) {
    const lost = t.mock.method(f.a.seller(), 'accept', async () => {
      throw new Error('synthetic connection that ended');
    });
    await rig.ask(2).catch(() => undefined);
    lost.mock.restore();
  }
  const buyer = (await singleSlot(rig))(t);
  const app = async (renewalBudgetAtomic: string) => {
    const policy = {
      version: BUYER_API.VERSION,
      policyId: 'fixture',
      network: terms.network,
      payer: terms.buyer,
      mint: terms.mint,
      model: 'qwen',
      maxTokens: 256,
      maxAtomic: '100',
      depositAtomic: terms.depositAtomic,
      renewalBudgetAtomic,
    };
    const seller = {
      owner: terms.owner,
      nodeId: terms.sellerNodeId,
      modelId: policy.model,
      variant: null,
      quantization: null,
      expiresAt: terms.expiresAt,
      contextTokens: 1024,
      inputAtomicPerMtok: '1',
      outputAtomicPerMtok: '2',
    };
    const funding = await fundingHandlers({
      accepts: () => true,
      fundable: async () => true,
      policy: () => ({ ...policy, network: DEVNET, mint: DEVNET_USDC }),
      rpcUrl: async () => 'https://example.invalid',
      balance: async () => terms.depositAtomic,
      resolveOffer: async () => seller,
      remaining: () => rig.eligibility(CONTINUE, false, renewalBudgetAtomic),
      switching: (_policy, chosen) =>
        switchingCredit(environment, policy, chosen),
      copy: () => {},
      open: async () => {},
    }).balance({ sender: {}, senderFrame: {} }, [terms.sellerNodeId]);
    assert.ok(funding);
    return {
      available: autoFundingAvailable(policy, [funding]),
      switching: await switchingCredit(environment, policy, seller),
    };
  };
  const ask = async () => {
    f.a.time(f.a.now() + 1);
    const { quote, input } = f.offers[0]!;
    return buyer.execute(await quote(9), input, t.signal);
  };
  const replaced = async () => {
    const text = await readFile(f.paths.legacy.state, 'utf8');
    return (JSON.parse(text).history?.length ?? 0) > 0;
  };
  return { ...rig, a: f.a, single: buyer, app, ask, replaced };
}

for (const listed of [true, false])
  void test(`the app offers a deposit with the seller of a settled single-slot channel, ${listed ? 'in' : 'out of'} the list, and the buyer opens it`, async (t) => {
    const { a, single, app, ask, replaced, row } = await slot(t);
    const { depositAtomic, sellerNodeId } = a.terms;
    await a.seller().close();
    if (listed) await single.reconcileNow(sellerNodeId, t.signal);
    else await single.reconcile(t.signal);
    assert.equal((await row())?.legacy, listed || undefined);
    for (const cap of [NO_SPENDING_CAP_ATOMIC, depositAtomic])
      assert.deepEqual(await app(cap), { available: true, switching: null });
    const short = await app(String(BigInt(depositAtomic) - 1n));
    assert.equal(short.available, FUNDING.channelLimit);
    await assert.rejects(ask(), refusedOpening);
    assert.equal(await replaced(), true);
  });

void test('the app offers no deposit while the last answer of a single-slot channel is not confirmed, and the buyer opens nothing', async (t) => {
  const { a, app, ask, replaced } = await slot(t, true);
  a.confirmed(false);
  await a
    .seller()
    .close()
    .catch(() => undefined);
  for (const cap of [NO_SPENDING_CAP_ATOMIC, a.terms.depositAtomic])
    assert.equal((await app(cap)).available, SESSION_CODES.STATUS_UNKNOWN);
  await assert.rejects(ask());
  assert.equal(await replaced(), false);
});

void test('the app offers no deposit while the money of a single-slot channel is not back, and the buyer opens nothing', async (t) => {
  const { a, single, app, ask, replaced, row } = await slot(t);
  a.time(a.terms.expiresAt + 1);
  a.confirmed(false);
  await single.returnExpired(t.signal).catch(() => undefined);
  assert.notEqual((await row())?.stored?.snapshot.state, SESSION_STATES.CLOSED);
  for (const cap of [NO_SPENDING_CAP_ATOMIC, a.terms.depositAtomic])
    assert.equal((await app(cap)).available, SESSION_CODES.EXPIRED);
  await assert.rejects(ask());
  assert.equal(await replaced(), false);
});

void test('the app offers no deposit after a single-slot channel settled for less than its answers, and the buyer opens nothing', async (t) => {
  const { a, single, app, ask, replaced, row } = await slot(t);
  const { depositAtomic, sellerNodeId } = a.terms;
  a.sellerOptions.observe = async (channelId: string) =>
    observedSettlement(a.sellerOptions.paths, {
      channelId,
      chargedAtomic: '0',
      refundedAtomic: depositAtomic,
      transaction: 'syntheticShortSettlement',
    });
  await single.reconcileNow(sellerNodeId, t.signal).catch(() => undefined);
  const stored = (await row())?.stored;
  assert.equal(stored?.settled, true);
  assert.equal(stored.archivedProof, undefined);
  assert.deepEqual(await app(NO_SPENDING_CAP_ATOMIC), {
    available: SESSION_CODES.CLOSED,
    switching: null,
  });
  assert.deepEqual(await app(depositAtomic), {
    available: SESSION_CODES.CLOSED,
    switching: {
      poolLimited: true,
      poolRefusal: BUYER_POOL_REFUSAL.SELLER_CHANNEL,
    },
  });
  await assert.rejects(ask());
  assert.equal(await replaced(), false);
});
