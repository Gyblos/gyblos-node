import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test, type TestContext } from 'node:test';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { switchingCredit } from '@gyblos/node/buyer-funding';
import { BUYER_POOL_REFUSAL } from '@gyblos/node/constants';
import { poolSellerDeposit } from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { sessionRig } from './support/batch-session';

const OTHER_NODE_ID = '56'.repeat(32);

async function poolAllowsSellerDeposit(
  ...args: Parameters<typeof poolSellerDeposit>
) {
  return (await poolSellerDeposit(...args)).allowed;
}

async function rigFor(t: TestContext, depositAtomic: string) {
  const rig = await sessionRig({ depositAtomic });
  t.after(rig.dispose);
  t.mock.method(Date, 'now', rig.now);
  const environment = { GYBLOS_HOME: rig.root };
  const policy = {
    version: BUYER_API.VERSION,
    policyId: 'fixture',
    network: rig.terms.network,
    payer: rig.terms.buyer,
    mint: rig.terms.mint,
    model: 'qwen',
    maxTokens: 256,
    maxAtomic: '100',
    depositAtomic: rig.terms.depositAtomic,
  };
  const seller = {
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    modelId: policy.model,
    variant: null,
    quantization: null,
    expiresAt: rig.terms.expiresAt,
    contextTokens: 1024,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '2',
  };
  const other = { ...seller, nodeId: OTHER_NODE_ID };
  return { rig, environment, policy, seller, other };
}

void test('a partly used channel is committed at its full deposit when the limit refuses another seller', async (t) => {
  const { rig, environment, policy, other } = await rigFor(t, '20000');
  await rig.open();
  await rig.serve(1, '40');
  const read = (renewalBudgetAtomic: string) =>
    switchingCredit(environment, { ...policy, renewalBudgetAtomic }, other);
  const refused = {
    poolLimited: true,
    poolRefusal: BUYER_POOL_REFUSAL.LIMIT,
    poolCommittedAtomic: '20000',
  };
  assert.deepEqual(await read('30000'), refused);
  assert.deepEqual(await read('39999'), refused);
  assert.equal(await read('40000'), null);
});

void test('one pool read gives the decision, the reason and the committed deposit together', async (t) => {
  const { rig, environment, policy, other } = await rigFor(t, '20000');
  await rig.open();
  await rig.serve(1, '40');
  const paths = batchPoolPathsIn(environment);
  assert.deepEqual(
    await poolSellerDeposit(paths, other.nodeId, '30000', '20000'),
    {
      allowed: false,
      pending: false,
      sellerChannel: false,
      committedAtomic: '20000',
    },
  );
  assert.equal(
    await poolAllowsSellerDeposit(paths, other.nodeId, '30000', '20000'),
    false,
  );
  assert.equal(
    await poolAllowsSellerDeposit(paths, other.nodeId, '40000', '20000'),
    true,
  );
  assert.equal(
    (
      await poolSellerDeposit(
        paths,
        other.nodeId,
        '40000',
        policy.depositAtomic,
      )
    ).allowed,
    true,
  );
});

void test('an own channel that is not closed is refused as the seller channel, never as a limit', async (t) => {
  const { rig, environment, policy, seller } = await rigFor(t, '20000');
  await rig.open();
  await rig.serve(1, '40');
  const paths = batchPoolPathsIn(environment);
  assert.deepEqual(
    await poolSellerDeposit(paths, seller.nodeId, '30000', '20000'),
    {
      allowed: false,
      pending: false,
      sellerChannel: true,
      committedAtomic: '20000',
    },
  );
  assert.equal(
    await switchingCredit(
      environment,
      { ...policy, renewalBudgetAtomic: '30000' },
      seller,
    ),
    null,
  );
});

void test('an over-committed pool refuses a seller with no record without reading that seller state', async (t) => {
  const { rig, environment, other } = await rigFor(t, '20000');
  await rig.open();
  await rig.serve(1, '40');
  const paths = batchPoolPathsIn(environment);
  const { state } = batchPoolChannelPaths(paths, other.nodeId);
  await mkdir(dirname(state), { recursive: true });
  await writeFile(state, '{not a record');
  assert.deepEqual(
    await poolSellerDeposit(paths, other.nodeId, '10000', '20000'),
    {
      allowed: false,
      pending: false,
      sellerChannel: false,
      committedAtomic: '20000',
    },
  );
});

void test('a request in progress with another seller never refuses this one, but its deposit counts against the limit', async (t) => {
  const { rig, environment, policy, other } = await rigFor(t, '20000');
  rig.confirmed(false);
  await rig.open();
  assert.equal(
    await switchingCredit(
      environment,
      { ...policy, renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC },
      other,
    ),
    null,
  );
  const limited = await switchingCredit(
    environment,
    { ...policy, renewalBudgetAtomic: '20000' },
    other,
  );
  assert.equal(limited?.poolRefusal, BUYER_POOL_REFUSAL.LIMIT);
});
