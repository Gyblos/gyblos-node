import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import {
  batchSessionSpent,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
  rowlessDepositRefused,
  unrecordedKeyCharge,
} from '@gyblos/payments-upto/batch-session';
import type { PaymentSessionError } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { readCatalog, writeCatalog, writeJournal } from './support/pool-slots';

interface Journal {
  requests: Record<
    string,
    { bill: { chargedAtomic: string } | null; accepted: boolean }
  >;
  blocks?: Record<string, unknown>;
  cumulativeAtomic: string;
}
function folded(text: string) {
  const { requests, blocks, ...journal } = JSON.parse(text) as Journal;
  const rows = Object.entries(requests).map(([requestId, { bill }]) => {
    const row = Buffer.alloc(9);
    row.write(requestId.slice(-12), 'hex');
    row.writeUIntBE(Number(bill?.chargedAtomic), 6, 3);
    return row;
  });
  return JSON.stringify({
    ...journal,
    requests: {},
    ...(blocks && { blocks: {} }),
    folded: {
      count: rows.length,
      atomic: journal.cumulativeAtomic,
      rows: Buffer.concat(rows).toString('base64'),
    },
  });
}

type Rig = Awaited<ReturnType<typeof sessionRig>>;
async function answers(rig: Rig, journal: string) {
  const paths = batchPoolPathsIn({ GYBLOS_HOME: rig.root });
  await rm(paths.state, { force: true });
  await writeJournal(paths, null, journal);
  const { sellerNodeId } = rig.terms;
  const { requestId } = rig.request(1);
  const listed = (await inspectBatchPool(paths)).map(
    ({ stored, ...row }) => row,
  );
  const session = await inspectBatchSession(paths.legacy);
  const reads = {
    listed,
    session: { ...session },
    spent: session && batchSessionSpent(session),
    refused: await rowlessDepositRefused(paths, sellerNodeId),
    unrecorded: await unrecordedKeyCharge(paths, { requestId, sellerNodeId }),
  };
  const withPool = async <T>(
    read: (pool: Awaited<ReturnType<typeof openBatchBuyerPool>>) => Promise<T>,
  ) => {
    const pool = await openBatchBuyerPool({
      paths,
      now: rig.now,
      totalDepositAtomic: '20000',
      backend: async () => assert.fail('unexpected backend'),
    });
    try {
      return await read(pool);
    } finally {
      await pool.dispose();
    }
  };
  const held = async (index: number) => {
    const catalog = await readCatalog(paths);
    const question = { requestId: rig.request(index).requestId };
    Object.assign(catalog.entries[0]!, question, { uncertain: true });
    await writeCatalog(paths, catalog);
    return withPool((pool) => pool.resolve(sellerNodeId));
  };
  const begun = (index: number) =>
    withPool((pool) =>
      pool.begin(sellerNodeId, rig.request(index).requestId).then(
        () => 'accepted',
        (error: PaymentSessionError) => error.code,
      ),
    );
  return {
    ...reads,
    budget: await withPool((pool) => pool.budget()),
    repeated: await begun(1),
    next: await begun(2),
    answered: await held(1),
    unanswered: await held(2),
  };
}

for (const charge of ['0', '40'])
  for (const closed of [false, true])
    void test(`every reader answers the same about folded questions (charge: ${charge}, closed: ${closed})`, async (t) => {
      const rig = await sessionRig({ transaction: 'syntheticConfirmedClose' });
      await rig.open();
      await rig.serve(1, charge);
      if (closed) {
        await rig.seller().close();
        const { paths } = rig.buyerOptions;
        assert.ok(await rig.buyer.reconcile((id) => rig.observeAt(paths, id)));
      }
      await rig.dispose();
      const whole = await readFile(rig.buyerOptions.paths.state, 'utf8');
      const expected = await answers(rig, whole);
      assert.equal(expected.unrecorded, undefined);
      assert.equal(expected.answered, true);
      assert.equal(expected.unanswered, closed);
      assert.deepEqual(await answers(rig, folded(whole)), expected);
    });
