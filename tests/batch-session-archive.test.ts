import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  BATCH_RENEWAL_STATE,
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
  renewBatchSession,
  unrecordedKeyCharge,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { blockIntent } from './support/session-block-intent';

const CUT = 'ab'.repeat(32);
const CHARGE = '5';
type Rig = Awaited<ReturnType<typeof sessionRig>>;
type Side = {
  buyer: Awaited<ReturnType<typeof createBatchBuyer>>;
  seller: Awaited<ReturnType<typeof createBatchSeller>>;
  terms: PaymentSessionTerms;
};

function smallHistory(t: TestContext) {
  const { maxHistory } = BATCH_RENEWAL_STATE;
  Object.assign(BATCH_RENEWAL_STATE, { maxHistory: 3 });
  t.after(() => Object.assign(BATCH_RENEWAL_STATE, { maxHistory }));
}
async function closedRig() {
  const rig = await sessionRig({ sellerNodeId: '34'.repeat(32) });
  await rig.dispose();
  return rig;
}
async function channels(
  rig: Rig,
  count: number,
  awaited: () => string[],
  use: (side: Side, index: number) => Promise<void>,
) {
  let { terms } = rig;
  const renew = async (
    paths: Rig['buyerOptions']['paths'],
    channelId: string,
    own: boolean,
  ) =>
    renewBatchSession({
      paths,
      expectedChannelId: channelId,
      terms,
      now: rig.now,
      awaited: own ? awaited : () => [],
      observe: (id) => rig.observeAt(paths, id),
    });
  for (let index = 1; index <= count; index++) {
    const buyer = await createBatchBuyer({
      ...rig.buyerOptions,
      terms,
      awaited,
    });
    const seller = await createBatchSeller({ ...rig.sellerOptions, terms });
    await seller.open(await buyer.open(undefined, true));
    await use({ buyer, seller, terms }, index);
    const { channelId } = await seller.close();
    await buyer.reconcile((id) => rig.observeAt(rig.buyerOptions.paths, id));
    await buyer.dispose();
    await seller.dispose();
    terms = { ...terms, expiresAt: terms.expiresAt + 1 };
    await renew(rig.buyerOptions.paths, channelId, true);
    await renew(rig.sellerOptions.paths, channelId, false);
  }
}
async function part(rig: Rig, { buyer, seller, terms }: Side, index: number) {
  const request = rig.request(index);
  await buyer.beginBlocks(request, index === 1 ? CUT : undefined);
  await seller.reserveBlocks(request, terms.buyerNodeId);
  const intent = blockIntent(request, 0, CHARGE, index !== 1);
  await seller.checkpoint(intent);
  const voucher = await buyer.approveBlock(intent, CHARGE);
  await seller.acceptBlock(intent, voucher, terms.buyerNodeId);
  await buyer.acknowledgeBlock(intent);
}
const keyCharge = (rig: Rig, index: number) =>
  unrecordedKeyCharge(batchPoolPathsIn({ GYBLOS_HOME: rig.root }), {
    requestId: rig.request(index).requestId,
    sellerNodeId: rig.terms.sellerNodeId,
  });

for (const waits of [true, false])
  void test(`an archived channel keeps what it charged and its cut answer, and is never read as free (a key waits: ${waits})`, async (t) => {
    smallHistory(t);
    const rig = await closedRig();
    const awaited = () => (waits ? [rig.request(1).requestId] : []);
    await channels(rig, 6, awaited, (side, index) => part(rig, side, index));
    const { paths } = rig.buyerOptions;
    const stored = await inspectBatchSession(paths);
    assert.equal(stored?.priorSpentAtomic, '30');
    assert.deepEqual(stored?.interruptedQuestions, [CUT]);
    assert.deepEqual(
      await keyCharge(rig, 1),
      waits ? { kind: 'unknown' } : '0',
    );
  });

void test('a compacted window retains every paid interrupted prefix', async (t) => {
  smallHistory(t);
  const rig = await sessionRig({ maxInFlight: 2 });
  t.after(() => rm(rig.root, { recursive: true, force: true }));
  await rig.dispose();
  const requests = [rig.request(1), rig.request(2)];
  await channels(
    rig,
    4,
    () => [],
    async ({ buyer, seller, terms }, index) => {
      if (index !== 1) return;
      assert.ok(seller.stopAtPrefix);
      for (const row of requests) {
        await buyer.beginBlocks(row, row.requestDigest);
        await seller.reserveBlocks(row, terms.buyerNodeId);
        const intent = blockIntent(
          row,
          0,
          CHARGE,
          false,
          buyer.snapshot().cumulativeAtomic,
        );
        await seller.checkpoint(intent);
        const voucher = await buyer.approveBlock(intent, CHARGE);
        await seller.acceptBlock(intent, voucher, terms.buyerNodeId);
        await buyer.acknowledgeBlock(intent);
        await seller.stopAtPrefix(intent);
      }
    },
  );
  const stored = await inspectBatchSession(rig.buyerOptions.paths);
  assert.equal(stored?.priorSpentAtomic, '10');
  assert.deepEqual(
    stored?.interruptedQuestions,
    requests.map((row) => row.requestDigest),
  );
});

void test('a question that one channel refused and a later one charged is not read as free', async () => {
  const rig = await closedRig();
  const request = rig.request(1);
  await channels(
    rig,
    2,
    () => [request.requestId],
    async (side, index) => {
      if (index === 2) return part(rig, side, 1);
      const { channelId } = side.buyer.snapshot();
      await side.buyer.begin(request);
      await side.buyer.releaseDeclined?.(channelId, request, false);
    },
  );
  assert.equal(await keyCharge(rig, 1), undefined);
});

void test('a journal whose folded or archived totals were changed is refused', async (t) => {
  smallHistory(t);
  const rig = await closedRig();
  await channels(
    rig,
    6,
    () => [],
    (side, index) => part(rig, side, index),
  );
  const { paths } = rig.buyerOptions;
  const text = await readFile(paths.state, 'utf8');
  const changes: ((record: {
    archive: object;
    history: {
      archive?: object;
      folded?: { atomic: string; rows: string; count: number };
    }[];
  }) => void)[] = [
    ({ archive, history }) => {
      history[0]!.archive = archive;
    },
    ({ history }) => {
      history[0]!.folded!.atomic = '4';
    },
    ({ history }) => {
      const rows = Buffer.from(history[0]!.folded!.rows, 'base64');
      rows.writeUIntBE(6, 6, 3);
      history[0]!.folded!.rows = rows.toString('base64');
    },
  ];
  for (const change of changes) {
    const record = JSON.parse(text);
    change(record);
    await writeFile(paths.state, JSON.stringify(record));
    await assert.rejects(inspectBatchSession(paths), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  }
  await writeFile(paths.state, text);
  assert.equal((await inspectBatchSession(paths))?.priorSpentAtomic, '30');
});
