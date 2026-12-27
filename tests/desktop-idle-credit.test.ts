import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import {
  autoFundingAvailable,
  fundedByIdle,
  parseBuyerFunding,
  pinnedFundingNotice,
  type BuyerFunding,
} from '@gyblos/desktop/funding-model';
import { switchingCredit } from '@gyblos/node/buyer-funding';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { BUYER_POOL_REFUSAL } from '@gyblos/node/constants';
import { refundableAtomic } from '@gyblos/node/idle-deposit-release';
import {
  inspectBatchPool,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { PAYMENT_SESSION } from '@gyblos/protocol/payment-session';

import { multisellerLoopback } from './support/multiseller-session';

const DEPOSIT = '10000';
const PAYER = '11111111111111111111111111111111';

async function idleWithA(t: TestContext) {
  const fixture = await multisellerLoopback(null);
  const manager = createBuyerSessionPool(fixture.options);
  t.after(async () => {
    await manager.close();
    await fixture.close();
  });
  const offer = fixture.offers[0]!;
  await manager.execute(await offer.quote(1), offer.input, t.signal);
  await manager.close();
  const { terms } = fixture.a;
  const policy: BuyerApiPolicy = {
    version: BUYER_API.VERSION,
    policyId: 'fixture',
    network: terms.network,
    payer: terms.buyer,
    mint: terms.mint,
    model: 'qwen',
    maxTokens: 256,
    maxAtomic: '100',
    depositAtomic: DEPOSIT,
    renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
  };
  const seller = {
    owner: fixture.b.terms.owner,
    nodeId: fixture.b.terms.sellerNodeId,
    modelId: policy.model,
    variant: null,
    quantization: null,
    expiresAt: terms.expiresAt,
    contextTokens: 1024,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '2',
  };
  const [row] = await inspectBatchPool(fixture.paths);
  assert.ok(row);
  const idle = refundableAtomic(row);
  assert.ok(idle > 0n && idle < BigInt(DEPOSIT));
  const missing = String(BigInt(DEPOSIT) - idle);
  const credit = (
    changes: Partial<BuyerApiPolicy> = {},
    wallet: Partial<NonNullable<Parameters<typeof switchingCredit>[3]>> = {},
    chosen = seller,
  ) =>
    switchingCredit(
      { GYBLOS_HOME: join(fixture.a.root, 'multi') },
      { ...policy, ...changes },
      chosen,
      {
        availableAtomic: missing,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
        now: fixture.a.now(),
        ...wallet,
      },
    );
  return { fixture, credit, idle: String(idle), missing, seller };
}

void test('a wallet short of the smallest deposit counts what an idle channel would return', async (t) => {
  const { credit, idle } = await idleWithA(t);
  assert.deepEqual(await credit(), { idleAtomic: idle });
});

void test('an idle channel is not counted when closing it would still not reach the smallest deposit', async (t) => {
  const { credit, missing } = await idleWithA(t);
  const availableAtomic = String(BigInt(missing) - 1n);
  assert.equal(await credit({}, { availableAtomic }), null);
});

void test('an idle channel is not counted when the wallet already pays for the opening', async (t) => {
  const { credit } = await idleWithA(t);
  assert.equal(await credit({}, { availableAtomic: DEPOSIT }), null);
});

void test('idle channels are counted only when the buyer continues and opens channels by itself', async (t) => {
  const { credit } = await idleWithA(t);
  for (const whenExhausted of [
    CHANNEL_WHEN_EXHAUSTED.ASK,
    CHANNEL_WHEN_EXHAUSTED.STOP,
  ])
    assert.equal(await credit({}, { whenExhausted }), null);
  assert.equal(await credit({ automaticChannels: false }), null);
});

void test('an expired channel is not counted, and neither is the channel of the chosen seller', async (t) => {
  const { fixture, credit, seller } = await idleWithA(t);
  assert.equal(await credit({}, { now: fixture.a.terms.expiresAt }), null);
  const { owner, sellerNodeId } = fixture.a.terms;
  assert.equal(
    await credit({}, {}, { ...seller, owner, nodeId: sellerNodeId }),
    null,
  );
});

void test('a channel with an answer in progress or a payment in doubt is not counted', async (t) => {
  const { fixture, credit } = await idleWithA(t);
  const pool = await openBatchBuyerPool({
    paths: fixture.paths,
    now: fixture.a.now,
    backend: async () => assert.fail('unexpected backend'),
  });
  try {
    await pool.begin(
      fixture.a.terms.sellerNodeId,
      'ab'.repeat(PAYMENT_SESSION.requestIdBytes),
    );
  } finally {
    await pool.dispose();
  }
  assert.equal(await credit(), null);
});

void test('a continue limit is checked as if the idle channel were closed', async (t) => {
  const { credit, idle } = await idleWithA(t);
  const limited = {
    poolLimited: true,
    poolRefusal: BUYER_POOL_REFUSAL.LIMIT,
    poolCommittedAtomic: DEPOSIT,
  };
  assert.deepEqual(await credit({ renewalBudgetAtomic: DEPOSIT }), {
    ...limited,
    idleAtomic: idle,
  });
  assert.deepEqual(
    await credit({
      renewalBudgetAtomic: DEPOSIT,
      depositAtomic: String(BigInt(DEPOSIT) + 1n),
    }),
    limited,
  );
});

const policy = { payer: PAYER, depositAtomic: '1000000', maxAtomic: '1000000' };
const short: BuyerFunding = {
  network: DEVNET,
  payer: PAYER,
  faucetAvailable: true,
  balanceAtomic: '600',
  channelRemainingAtomic: null,
};

void test('the funding read hands the wallet balance to the idle count and returns it to the window', async () => {
  const asked: (string | null)[] = [];
  const service = fundingHandlers({
    accepts: () => true,
    fundable: async () => true,
    policy: () => ({
      ...policy,
      version: BUYER_API.VERSION,
      policyId: 'fixture',
      model: 'qwen',
      maxTokens: 256,
      network: DEVNET,
      mint: DEVNET_USDC,
    }),
    rpcUrl: async () => 'https://example.invalid',
    balance: async () => '600',
    resolveOffer: async () => ({
      owner: PAYER,
      nodeId: '56'.repeat(32),
      modelId: 'qwen',
      variant: null,
      quantization: null,
      expiresAt: 1,
      contextTokens: 1024,
      inputAtomicPerMtok: '1',
      outputAtomicPerMtok: '2',
    }),
    remaining: async () => ({ blocker: null, channelRemainingAtomic: null }),
    switching: async (_policy, _seller, balanceAtomic) => {
      asked.push(balanceAtomic);
      return { idleAtomic: '999000' };
    },
    copy: () => {},
    open: async () => {},
  });
  const read = await service.balance({ sender: {}, senderFrame: {} }, [
    '56'.repeat(32),
  ]);
  assert.deepEqual(asked, ['600']);
  assert.equal(parseBuyerFunding(read)?.idleAtomic, '999000');
});

void test('a chosen seller is funded by the wallet plus the idle channels, and Auto is not', () => {
  const idle = { ...short, idleAtomic: '999000' };
  assert.equal(autoFundingAvailable(policy, [fundedByIdle(short)]), false);
  assert.equal(autoFundingAvailable(policy, [fundedByIdle(idle)]), true);
  assert.equal(autoFundingAvailable(policy, [idle]), false);
});

void test('a continue limit that closing idle channels satisfies does not stop the chosen seller', () => {
  const limited: BuyerFunding = {
    ...short,
    poolLimited: true,
    poolRefusal: BUYER_POOL_REFUSAL.LIMIT,
    poolCommittedAtomic: '1000000',
  };
  assert.equal(typeof pinnedFundingNotice(limited, policy), 'string');
  const idle = { ...limited, idleAtomic: '999000' };
  assert.equal(pinnedFundingNotice(idle, policy), undefined);
  assert.equal(fundedByIdle(idle).poolLimited, undefined);
});

void test('a recharged idle channel frees all it holds from the continue limit', async (t) => {
  const { fixture, credit } = await idleWithA(t);
  const { sellerNodeId } = fixture.a.terms;
  const { state } = batchPoolChannelPaths(fixture.paths, sellerNodeId);
  const record = JSON.parse(await readFile(state, 'utf8'));
  const topUps = { depositedAtomic: '25000', sent: 1, sentAt: 1 };
  await writeFile(state, JSON.stringify({ ...record, topUps }));
  const renewalBudgetAtomic = DEPOSIT;
  assert.deepEqual(await credit({ renewalBudgetAtomic }), {
    poolLimited: true,
    poolRefusal: BUYER_POOL_REFUSAL.LIMIT,
    poolCommittedAtomic: '24960',
    idleAtomic: '24960',
  });
});
