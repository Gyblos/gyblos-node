import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { keyCharges } from '@gyblos/buyer/session-key-proof';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { openBuyerApiKeys } from '@gyblos/node/buyer-api-key-storage';
import {
  acceptedRequestCharge,
  BATCH_QUESTION_STATE,
  createBatchBuyer,
  finalizedKeyCharge,
  finalizedRequestCharge,
  unrecordedKeyCharge,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CHARGE } from '@gyblos/protocol/buyer-api-keys';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const HELD = 8;
const KEPT = { keepWhole: 2, maxRows: 4 };
const CHARGE = 5;
const ASKED = 30;
const FORGOTTEN = 1;

function smallJournal(t: TestContext) {
  const { maxRequests } = BATCH_SESSION_DEFAULTS;
  const { keepWhole, maxRows } = BATCH_QUESTION_STATE;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests: HELD });
  Object.assign(BATCH_QUESTION_STATE, KEPT);
  t.after(() => {
    Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests });
    Object.assign(BATCH_QUESTION_STATE, { keepWhole, maxRows });
  });
}

async function longChannel(
  t: TestContext,
  awaited: () => string[] | undefined,
  asked = ASKED,
) {
  smallJournal(t);
  const rig = await sessionRig();
  await rig.open();
  await rig.buyer.dispose();
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    awaited,
  });
  t.after(async () => {
    await buyer.dispose();
    await rig.seller().dispose();
  });
  const { buyerNodeId, sellerNodeId } = rig.terms;
  const ask = async (index: number) => {
    const request = rig.request(index);
    await buyer.begin(request);
    await rig.seller().reserve(request, buyerNodeId);
    const bill = await rig.seller().finish(request.requestId, String(CHARGE));
    const voucher = await buyer.approve(bill, String(CHARGE));
    await rig.seller().accept(bill, voucher, buyerNodeId);
    await buyer.acknowledge(request.requestId);
  };
  for (let index = 1; index <= asked; index++) await ask(index);
  const { paths } = rig.buyerOptions;
  const { maxAtomic } = rig.request(1);
  const reference = (index: number) => ({
    channelId: buyer.snapshot().channelId,
    sellerNodeId,
    requestId: rig.request(index).requestId,
    baseAtomic: String((index - 1) * CHARGE),
  });
  const scope = {
    network: rig.terms.network,
    mint: rig.terms.mint,
    payer: rig.terms.buyer,
  };
  return {
    rig,
    ask,
    reference,
    journal: async () => JSON.parse(await readFile(paths.state, 'utf8')),
    policy: {
      ...scope,
      version: BUYER_API.VERSION,
      policyId: 'fixture',
      model: 'fixture',
      maxTokens: 1,
      maxAtomic,
    },
    neverRecorded: (index: number) =>
      unrecordedKeyCharge(batchPoolPathsIn({ GYBLOS_HOME: rig.root }), {
        requestId: rig.request(index).requestId,
        sellerNodeId,
      }),
    keyCharge: async (index: number) =>
      finalizedKeyCharge(
        paths,
        {
          requestId: rig.request(index).requestId,
          executionDigest: rig.request(index).requestDigest,
          maxAtomic,
          sellerNodeId,
        },
        scope,
        buyerNodeId,
        async (_terms, id) => rig.sellerOptions.observe(id),
      ),
    paths,
  };
}

void test('a question that the journal folded still has its exact charge', async (t) => {
  const { rig, reference, policy, keyCharge, journal, paths } =
    await longChannel(t, () => []);
  const { requests, folded } = await journal();
  const oldest = ASKED - Object.keys(requests).length - KEPT.maxRows + 1;
  assert.equal(folded.count, ASKED - Object.keys(requests).length);
  for (let index = oldest; index <= ASKED; index++)
    assert.deepEqual(
      await acceptedRequestCharge(paths, reference(index), policy),
      {
        chargedAtomic: String(CHARGE),
        cumulativeAtomic: String(index * CHARGE),
        depositAtomic: rig.terms.depositAtomic,
      },
    );
  assert.equal(
    await acceptedRequestCharge(
      paths,
      { ...reference(oldest), baseAtomic: '1' },
      policy,
    ),
    undefined,
  );
  const settlement = await rig.seller().close();
  assert.equal(settlement.chargedAtomic, String(ASKED * CHARGE));
  for (const index of [oldest, ASKED])
    assert.equal(await keyCharge(index), String(CHARGE));
  assert.equal(await keyCharge(oldest - 1), undefined);
});

void test('a question that no key waits for is forgotten without leaving a doubt', async (t) => {
  const { neverRecorded, journal } = await longChannel(t, () => []);
  assert.equal((await journal()).archive, undefined);
  assert.equal(await neverRecorded(ASKED + 1), '0');
});

for (const [title, awaited] of [
  ['that a key waits for', [FORGOTTEN]],
  ['while the keys cannot be read', undefined],
] as const)
  void test(`a question ${title} is never read as free after the journal forgets it`, async (t) => {
    const waiting = awaited?.map((index) =>
      index.toString(16).padStart(32, '0'),
    );
    const { rig, reference, policy, neverRecorded, keyCharge, journal, paths } =
      await longChannel(t, () => waiting);
    assert.equal((await journal()).archive.unsure, true);
    assert.deepEqual(await neverRecorded(FORGOTTEN), { kind: 'unknown' });
    assert.equal(
      await acceptedRequestCharge(paths, reference(FORGOTTEN), policy),
      undefined,
    );
    await rig.seller().close();
    assert.equal(await keyCharge(FORGOTTEN), undefined);
    await assert.rejects(
      finalizedRequestCharge(
        paths,
        'http://127.0.0.1:9',
        reference(FORGOTTEN),
        policy,
        AbortSignal.timeout(100),
        batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
      ).then((found) => {
        if (found === undefined) throw new Error('no answer');
      }),
    );
  });

function keysOf(t: TestContext, rig: Awaited<ReturnType<typeof sessionRig>>) {
  const { GYBLOS_HOME } = process.env;
  process.env.GYBLOS_HOME = rig.root;
  t.after(() => {
    if (GYBLOS_HOME === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = GYBLOS_HOME;
  });
  const { network, mint, buyer, buyerNodeId } = rig.terms;
  const { confirmKeyCharge } = keyCharges(
    {
      endpoint: { id: () => ({ toString: () => buyerNodeId }) },
      role: { rpcUrl: 'http://127.0.0.1:9' },
    } as unknown as Parameters<typeof keyCharges>[0],
    { observeSettlement: async () => undefined },
    false,
    async () => undefined,
  );
  return () =>
    openBuyerApiKeys(
      process.env,
      { network, mint, payer: buyer },
      confirmKeyCharge,
    );
}

void test('a question that may have been forgotten counts its maximum and frees its seller', async (t) => {
  let awaited: string[] | undefined;
  const { rig, ask, journal } = await longChannel(t, () => awaited);
  assert.equal((await journal()).archive.unsure, true);
  const quote = (index: number) => ({
    ...rig.request(index),
    sellerNodeId: rig.terms.sellerNodeId,
  });
  const open = keysOf(t, rig);
  const { maxAtomic } = rig.request(1);
  const first = await open();
  const key = await first.create('Synthetic', String(BigInt(maxAtomic) * 9n));
  await first.operation(key.id).reserve(quote(ASKED + 1));
  await first.close();

  const second = await open();
  assert.equal(await second.blocked(rig.terms.sellerNodeId), true);
  await second.reconcileAbandoned();
  assert.equal(await second.blocked(rig.terms.sellerNodeId), false);
  const [counted] = (await second.snapshot()).keys;
  assert.equal(counted?.spentAtomic, maxAtomic);
  assert.equal(counted.settledAtomic, '0');
  assert.equal(counted.reservedAtomic, '0');

  const operation = second.operation(key.id);
  await operation.reserve(quote(ASKED + 2));
  awaited = second.awaited();
  await ask(ASKED + 2);
  await operation.complete(String(CHARGE), BUYER_KEY_CHARGE.APPROVED);
  assert.equal((await journal()).archive?.unsure, undefined);
  await second.operation(key.id).reserve(quote(ASKED + 3));
  await second.close();

  const third = await open();
  await third.reconcileAbandoned();
  const [released] = (await third.snapshot()).keys;
  assert.equal(
    released?.spentAtomic,
    String(BigInt(maxAtomic) + BigInt(CHARGE)),
  );
  assert.equal(released.reservedAtomic, '0');
  await third.close();
});

void test('a chat question that the journal forgot is never reviewed as free', async (t) => {
  const { rig, reference, policy, journal, paths } = await longChannel(
    t,
    () => [],
  );
  assert.equal((await journal()).archive, undefined);
  const review = (index: number) =>
    finalizedRequestCharge(
      paths,
      'http://127.0.0.1:9',
      reference(index),
      policy,
      AbortSignal.timeout(500),
      batchPoolPathsIn({ GYBLOS_HOME: rig.root }),
    ).catch(() => undefined);
  assert.equal(await review(FORGOTTEN), undefined);
  assert.deepEqual(await review(ASKED + 1), {
    chargeAtomic: '0',
    transaction: null,
  });
});

void test('the doubt ends when no key waits for an earlier question', async (t) => {
  const waiting = [FORGOTTEN.toString(16).padStart(32, '0')];
  const { ask, rig, neverRecorded, journal } = await longChannel(
    t,
    () => waiting,
  );
  waiting.length = 0;
  waiting.push(rig.request(ASKED + 1).requestId);
  await ask(ASKED + 1);
  assert.equal((await journal()).archive?.unsure, undefined);
  assert.equal(await neverRecorded(ASKED + 2), '0');
});

void test('a repeated question is refused while the journal holds it in any form', async (t) => {
  const { rig, ask } = await longChannel(t, () => [], HELD + 1);
  for (
    let index = HELD + 1 - KEPT.keepWhole - KEPT.maxRows;
    index <= HELD + 1;
    index++
  )
    await assert.rejects(ask(index), { code: SESSION_CODES.BINDING });
  assert.equal(
    rig.seller().snapshot().cumulativeAtomic,
    String((HELD + 1) * CHARGE),
  );
});
