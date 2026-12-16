import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { switchingCredit } from '@gyblos/node/buyer-funding';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { sessionRig } from './support/batch-session';

async function fundedChannel(t: TestContext, depositAtomic: string) {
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
  await rig.open();
  await rig.serve(1, '40');
  return { rig, environment, policy, seller };
}

void test('without a spending cap an open channel with the same seller is not a limit', async (t) => {
  const { rig, environment, policy, seller } = await fundedChannel(t, '20000');
  const { depositAtomic } = rig.terms;
  assert.equal(
    await switchingCredit(environment, { ...policy, depositAtomic }, seller),
    null,
  );
  assert.equal(
    await switchingCredit(
      environment,
      { ...policy, depositAtomic, renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC },
      seller,
    ),
    null,
  );
});

void test('a continue limit still keeps the pool from authorizing a second deposit for an open same-seller channel', async (t) => {
  const { rig, environment, policy, seller } = await fundedChannel(t, '20000');
  assert.deepEqual(
    await switchingCredit(
      environment,
      {
        ...policy,
        depositAtomic: rig.terms.depositAtomic,
        renewalBudgetAtomic: '30000',
      },
      seller,
    ),
    { poolLimited: true },
  );
});

void test('without a spending cap another seller is not limited while the wallet covers its deposit', async (t) => {
  const { rig, environment, policy, seller } = await fundedChannel(t, '20000');
  assert.equal(
    await switchingCredit(
      environment,
      { ...policy, depositAtomic: rig.terms.depositAtomic },
      { ...seller, nodeId: '56'.repeat(32) },
    ),
    null,
  );
});
