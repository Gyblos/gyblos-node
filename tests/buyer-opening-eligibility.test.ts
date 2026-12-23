import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { switchingCredit } from '@gyblos/node/buyer-funding';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import {
  createBatchBuyer,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import {
  multisellerLoopback,
  multisellerSession,
} from './support/multiseller-session';
import { REQUEST_ID, unsentRig } from './support/unsent-opening';

const NEXT_REQUEST_ID = '22'.repeat(16);
const UNKNOWN = {
  blocker: SESSION_CODES.STATUS_UNKNOWN,
  channelRemainingAtomic: null,
};
type Args = Parameters<typeof paidChannelEligibility>;

function eligible(
  home: string,
  terms: PaymentSessionTerms,
  selection: Partial<Args[1]>,
  observe: Args[3] = async () =>
    assert.fail('an opening channel is not observed yet'),
) {
  return paidChannelEligibility(
    { GYBLOS_HOME: home },
    {
      payer: terms.buyer,
      network: terms.network,
      mint: terms.mint,
      nodeId: terms.sellerNodeId,
      owner: terms.owner,
      ...selection,
    },
    () => terms.expiresAt - 1,
    observe,
    new AbortController().signal,
  );
}

async function unsigned(t: TestContext) {
  const fixture = await multisellerSession(undefined, null);
  t.after(fixture.close);
  const pool = await fixture.options.pool();
  t.after(pool.dispose);
  const { terms } = fixture.a;
  await pool.allocate(terms);
  await pool.begin(terms.sellerNodeId, REQUEST_ID);
  const home = join(fixture.a.root, 'multi');
  return { fixture, terms, home };
}

void test('a channel this buyer is opening is usable by the next question', async (t) => {
  const { rig, pool } = await unsentRig(t, false);
  const { terms, root } = rig;
  const [row] = await inspectBatchPool(pool);
  assert.equal(row?.stored?.openingPending, true);
  assert.deepEqual(
    await eligible(root, terms, {
      requestId: NEXT_REQUEST_ID,
      activeRequest: (id, seller) =>
        id === REQUEST_ID && seller === terms.sellerNodeId,
    }),
    {
      blocker: null,
      channelRemainingAtomic: terms.depositAtomic,
      channelId: row.stored.snapshot.channelId,
    },
  );
});

void test('a channel this buyer has not signed yet is usable by the next question', async (t) => {
  const { terms, home } = await unsigned(t);
  assert.deepEqual(await eligible(home, terms, { activeRequest: () => true }), {
    blocker: null,
    channelRemainingAtomic: null,
  });
});

void test('an opening no live request of this buyer owns stays unknown', async (t) => {
  const { rig } = await unsentRig(t, false);
  const { terms, root } = rig;
  assert.deepEqual(await eligible(root, terms, {}), UNKNOWN);
  assert.deepEqual(
    await eligible(root, terms, { activeRequest: () => false }),
    UNKNOWN,
  );
  const foreign = await eligible(root, terms, {
    activeRequest: () => true,
    payer: terms.owner,
  });
  assert.equal(foreign.blocker, SESSION_CODES.BINDING);
});

void test('a channel whose live question is written or already paid does not take another one', async (t) => {
  const fixture = await multisellerLoopback(null);
  t.after(fixture.close);
  const { terms, root } = fixture.a;
  const home = join(root, 'multi');
  const next = { requestId: NEXT_REQUEST_ID, activeRequest: () => true };
  const offer = fixture.offers[0]!;
  const buyer = createBuyerSessionPool(fixture.options);
  t.after(buyer.close);
  assert.equal(await buyer.prepare(await offer.quote(1), t.signal), true);
  await buyer.close();
  const pool = await fixture.options.pool();
  t.after(pool.dispose);
  await pool.begin(terms.sellerNodeId, REQUEST_ID);
  assert.equal((await eligible(home, terms, next)).blocker, null);
  const channel = await createBatchBuyer({
    ...fixture.a.buyerOptions,
    paths: batchPoolChannelPaths(fixture.paths, terms.sellerNodeId),
  });
  t.after(channel.dispose);
  const request = {
    requestId: REQUEST_ID,
    requestDigest: 'cd'.repeat(32),
    maxAtomic: '10',
  };
  await channel.begin(request);
  assert.deepEqual(await eligible(home, terms, next), UNKNOWN);
  const seller = fixture.a.seller();
  await seller.reserve(request, terms.buyerNodeId);
  await channel.approve(await seller.finish(REQUEST_ID, '10'), '10');
  await channel.acknowledge(REQUEST_ID);
  assert.deepEqual(await eligible(home, terms, next), UNKNOWN);
});

void test('an opening that ends while its row is being read is read again', async (t) => {
  const { rig, held, pool } = await unsentRig(t, false);
  const { terms, root } = rig;
  const [row] = await inspectBatchPool(pool);
  const opening = await readFile(pool.state);
  assert.equal(await held.resolve(terms.sellerNodeId, REQUEST_ID), true);
  const opened = await readFile(pool.state);
  writeFileSync(pool.state, opening);
  const asked: string[] = [];
  const answer = await eligible(
    root,
    terms,
    {
      activeRequest: (id) => {
        asked.push(id);
        writeFileSync(pool.state, opened);
        return false;
      },
    },
    async () => SESSION_STATES.OPEN,
  );
  assert.deepEqual(asked, [REQUEST_ID]);
  assert.deepEqual(answer, {
    blocker: null,
    channelRemainingAtomic: terms.depositAtomic,
    channelId: row?.stored?.snapshot.channelId,
  });
});

void test('a wallet check never waits for a deposit in doubt with another seller, and refuses when that record is missing', async (t) => {
  const { fixture, terms, home } = await unsigned(t);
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
    renewalBudgetAtomic: '30000',
  };
  const choice = ({ owner, sellerNodeId }: PaymentSessionTerms) => ({
    owner,
    nodeId: sellerNodeId,
    modelId: policy.model,
    variant: null,
    quantization: null,
    expiresAt: terms.expiresAt,
    contextTokens: 1024,
    inputAtomicPerMtok: '1',
    outputAtomicPerMtok: '2',
  });
  const environment = { GYBLOS_HOME: home };
  assert.equal(await switchingCredit(environment, policy, choice(terms)), null);
  const other = () =>
    switchingCredit(environment, policy, choice(fixture.b.terms));
  assert.equal(await other(), null);
  await rm(batchPoolChannelPaths(fixture.paths, terms.sellerNodeId).state);
  await assert.rejects(other(), { code: SESSION_CODES.UNVERIFIED });
});
