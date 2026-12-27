import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { keyCharges } from '@gyblos/buyer/session-key-proof';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { buyerApiKeyPathsIn } from '@gyblos/config/home';
import {
  createBuyerApiKeys,
  type BuyerApiKeys,
} from '@gyblos/node/buyer-api-keys';
import {
  BATCH_QUESTION_STATE,
  createBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_KEY_CODES } from '@gyblos/protocol/buyer-api-keys';
import {
  privateTemporaryPath,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { sessionRig } from './support/batch-session';

const CHARGE = '40';
const LIMIT = '10000';
const MAX_BYTES = 1_000_000;
const NEVER = 'http://127.0.0.1:9';
const DIES = {
  NEVER: 'never',
  BEFORE: 'before the key is written',
  HALF: 'with the key half written',
  AFTER: 'after the key is written',
} as const;
type Death = (typeof DIES)[keyof typeof DIES];

function unproven(error: unknown) {
  assert.ok(error instanceof Error && error.name === 'AbortError');
  return undefined;
}

async function journey(t: TestContext) {
  const { GYBLOS_HOME } = process.env;
  const rig = await sessionRig();
  process.env.GYBLOS_HOME = rig.root;
  t.after(async () => {
    if (GYBLOS_HOME === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = GYBLOS_HOME;
    await rig.dispose();
  });
  await rig.open();
  const { network, mint, buyer: payer, sellerNodeId, buyerNodeId } = rig.terms;
  const scope = { network, mint, payer };
  const { state: path } = buyerApiKeyPathsIn(process.env);
  let recover: () => Promise<unknown> = async () => undefined;
  const { confirmKeyCharge } = keyCharges(
    {
      endpoint: { id: () => ({ toString: () => buyerNodeId }) },
      role: { rpcUrl: NEVER },
    } as unknown as Parameters<typeof keyCharges>[0],
    { observeSettlement: async () => undefined },
    false,
    async () => recover(),
  );
  const quote = (index: number) => ({ ...rig.request(index), sellerNodeId });
  return {
    rig,
    path,
    scope,
    confirmKeyCharge,
    quote,
    recoverWith: (work: typeof recover) => void (recover = work),
    start: (dies: Death = DIES.NEVER) =>
      createBuyerApiKeys({
        scope,
        confirmCharge: confirmKeyCharge,
        files: {
          read: () => readPrivateFile(path, MAX_BYTES),
          write: async (text) => {
            if (dies === DIES.HALF)
              await writePrivateFile(
                privateTemporaryPath(path),
                text.slice(0, text.length / 2),
                MAX_BYTES,
              );
            if (dies === DIES.BEFORE || dies === DIES.HALF)
              throw new Error('synthetic death');
            await writePrivateFile(path, text, MAX_BYTES);
            if (dies === DIES.AFTER) throw new Error('synthetic death');
          },
        },
      }),
    ask: async (keys: BuyerApiKeys, keyId: string, index: number) => {
      const operation = keys.operation(keyId);
      const { requestId, requestDigest } = rig.request(index);
      await operation.reserve(quote(index));
      await operation.bindExecution(requestId, requestDigest);
      return operation;
    },
    sign: async (index: number) => {
      const request = rig.request(index);
      await rig.buyer.begin(request);
      await rig.seller().reserve(request, buyerNodeId);
      const bill = await rig.seller().finish(request.requestId, CHARGE);
      return { bill, voucher: await rig.buyer.approve(bill, CHARGE) };
    },
    proven: (index: number, changes: object = {}, deadlineMs = 200) =>
      confirmKeyCharge(
        {
          ...quote(index),
          executionDigest: rig.request(index).requestDigest,
          ...changes,
        },
        scope,
        AbortSignal.timeout(deadlineMs),
        true,
      ).catch(unproven),
  };
}

async function counted(keys: BuyerApiKeys) {
  const { keys: rows, blocked } = await keys.snapshot();
  const { spentAtomic, approvedAtomic, settledAtomic, reservedAtomic } =
    rows[0]!;
  return {
    spentAtomic,
    approvedAtomic,
    settledAtomic,
    reservedAtomic,
    blocked,
  };
}
const EXACT = {
  spentAtomic: CHARGE,
  approvedAtomic: CHARGE,
  settledAtomic: '0',
  reservedAtomic: '0',
  blocked: false,
};

const JOURNEYS: Death[][] = [
  [],
  [DIES.BEFORE],
  [DIES.HALF],
  [DIES.AFTER],
  [DIES.BEFORE, DIES.BEFORE],
  [DIES.BEFORE, DIES.HALF],
  [DIES.HALF, DIES.AFTER],
  [DIES.AFTER, DIES.BEFORE],
];
for (const deaths of JOURNEYS)
  void test(`a paid answer the key had not written down is counted once, exactly, on an open channel${deaths.length ? `, dying again ${deaths.join(' and ')}` : ''}`, async (t) => {
    const { rig, start, ask, quote } = await journey(t);
    const first = await start();
    const key = await first.create('Synthetic', LIMIT);
    await ask(first, key.id, 1);
    await rig.serve(1, CHARGE);
    for (const [index, death] of deaths.entries()) {
      const review = (await start(death)).reconcileAbandoned();
      if (deaths.slice(0, index).includes(DIES.AFTER)) await review;
      else await assert.rejects(review, { code: BUYER_KEY_CODES.REVIEW });
    }
    const last = await start();
    await last.reconcileAbandoned();
    assert.deepEqual(await counted(last), EXACT);
    await last.reconcileAbandoned(true);
    const again = await start();
    await again.reconcileAbandoned(true);
    assert.deepEqual(await counted(again), EXACT);
    assert.equal(await again.blocked(rig.terms.sellerNodeId), false);
    await again.operation(key.id).reserve(quote(2));
  });

void test('an answer signed but not yet accepted waits, and is counted once when its seller accepts it', async (t) => {
  const { rig, start, ask, sign, proven, recoverWith } = await journey(t);
  const first = await start();
  const key = await first.create('Synthetic', LIMIT);
  await ask(first, key.id, 1);
  const { bill, voucher } = await sign(1);
  assert.equal(await proven(1), undefined);
  recoverWith(async () => {
    await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
    await rig.buyer.acknowledge(bill.requestId);
  });
  await assert.rejects((await start(DIES.BEFORE)).reconcileAbandoned(), {
    code: BUYER_KEY_CODES.REVIEW,
  });
  for (let restart = 0; restart < 2; restart++) {
    const keys = await start();
    await keys.reconcileAbandoned();
    assert.deepEqual(await counted(keys), EXACT);
  }
});

void test('a question without its answer paid is neither counted nor released', async (t) => {
  const { rig, start, ask, proven } = await journey(t);
  const keys = await start();
  const key = await keys.create('Synthetic', LIMIT);
  await ask(keys, key.id, 1);
  await rig.buyer.begin(rig.request(1));
  assert.equal(await proven(1), undefined);
  const again = await start();
  await again.reconcileAbandoned();
  assert.deepEqual(await counted(again), {
    spentAtomic: '0',
    approvedAtomic: '0',
    settledAtomic: '0',
    reservedAtomic: rig.request(1).maxAtomic,
    blocked: true,
  });
});

void test('an answer the journal already folded is counted exactly', async (t) => {
  const { maxRequests } = BATCH_SESSION_DEFAULTS;
  const { keepWhole } = BATCH_QUESTION_STATE;
  Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests: 4 });
  Object.assign(BATCH_QUESTION_STATE, { keepWhole: 1 });
  t.after(() => {
    Object.assign(BATCH_SESSION_DEFAULTS, { maxRequests });
    Object.assign(BATCH_QUESTION_STATE, { keepWhole });
  });
  const { rig, start, ask } = await journey(t);
  const first = await start();
  const key = await first.create('Synthetic', LIMIT);
  await ask(first, key.id, 1);
  await rig.buyer.dispose();
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    awaited: () => first.awaited(),
  });
  t.after(() => buyer.dispose());
  for (let index = 1; index <= 6; index++) {
    const request = rig.request(index);
    const charge = index === 1 ? CHARGE : '7';
    await buyer.begin(request);
    await rig.seller().reserve(request, rig.terms.buyerNodeId);
    const bill = await rig.seller().finish(request.requestId, charge);
    const voucher = await buyer.approve(bill, charge);
    await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
    await buyer.acknowledge(request.requestId);
  }
  const { requests } = JSON.parse(
    await readFile(rig.buyerOptions.paths.state, 'utf8'),
  );
  assert.equal(Object.hasOwn(requests, rig.request(1).requestId), false);
  const last = await start();
  await last.reconcileAbandoned();
  assert.deepEqual(await counted(last), EXACT);
});

void test('a paid answer proves nothing for a reservation that does not match it', async (t) => {
  const { rig, proven, confirmKeyCharge, quote, scope } = await journey(t);
  await rig.serve(1, CHARGE);
  const { requestId, requestDigest, maxAtomic } = rig.request(1);
  assert.deepEqual(await proven(1, {}, 5000), { approvedAtomic: CHARGE });
  for (const changes of [
    { executionDigest: undefined },
    { executionDigest: rig.request(2).requestDigest },
    { maxAtomic: String(BigInt(maxAtomic) + 1n) },
    { sellerNodeId: '56'.repeat(32) },
  ])
    assert.equal(await proven(1, changes), undefined, JSON.stringify(changes));
  for (const field of ['payer', 'mint', 'network'] as const)
    assert.equal(
      await confirmKeyCharge(
        { ...quote(1), requestId, executionDigest: requestDigest },
        { ...scope, [field]: 'other' },
        AbortSignal.timeout(200),
        true,
      ).catch(unproven),
      undefined,
      field,
    );
});

void test('a charge the chain already proves is still counted as settled', async (t) => {
  const { rig, start, ask } = await journey(t);
  const first = await start();
  const key = await first.create('Synthetic', LIMIT);
  await ask(first, key.id, 1);
  await rig.serve(1, CHARGE);
  await rig.seller().close();
  await rig.buyer.reconcile(rig.sellerOptions.observe);
  const last = await start();
  await last.reconcileAbandoned();
  assert.deepEqual(await counted(last), {
    ...EXACT,
    approvedAtomic: '0',
    settledAtomic: CHARGE,
  });
});

void test('a paid answer is counted exactly when its seller closed the channel and the buyer has not seen it', async (t) => {
  const { rig, start, ask } = await journey(t);
  const first = await start();
  const key = await first.create('Synthetic', LIMIT);
  await ask(first, key.id, 1);
  await rig.serve(1, CHARGE);
  await rig.seller().close();
  const last = await start();
  await last.reconcileAbandoned();
  assert.deepEqual(await counted(last), EXACT);
});
