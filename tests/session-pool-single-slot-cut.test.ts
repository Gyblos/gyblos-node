import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import {
  batchSessionSpent,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { adoptedPool } from './support/adopted-pool';
import { everyWrite } from './support/journal-writes';
import { poolUnresolved } from './support/pool-unresolved';

const { CONTINUE } = CHANNEL_WHEN_EXHAUSTED;

for (const retire of [false, true])
  void test(`a renewal of the single-slot channel can be cut at any write (${retire ? 'open' : 'closed'})`, async (t) => {
    const { f, buyer, signal } = await adoptedPool(t, [], CONTINUE);
    const { sellerNodeId } = f.a.terms;
    await buyer.returnExpired(signal);
    if (!retire) {
      f.a.time(f.a.terms.expiresAt + 1);
      await f.a.seller().close();
      await buyer.returnExpired(signal);
      assert.equal(await poolUnresolved(buyer), false);
    }
    await buyer.close();
    const [old] = await inspectBatchPool(f.paths);
    assert.equal(old?.legacy, true);
    assert.equal(
      old.stored?.snapshot.state,
      retire ? SESSION_STATES.OPEN : SESSION_STATES.CLOSED,
    );
    const terms = { ...old.terms, expiresAt: f.a.now() + 3_600_001 };
    const pool = await f.options.pool();
    const moments = await everyWrite(t, f.paths.directory, () =>
      pool.renew(sellerNodeId, old.stored!.snapshot.channelId!, terms, retire),
    );
    await pool.dispose();
    const read = [];
    for (const restore of moments) {
      await restore();
      const reopened = await f.options.pool();
      const [row, ...others] = await reopened.list();
      await reopened.dispose();
      assert.equal(others.length, 0);
      assert.ok(row?.stored);
      assert.equal(row.legacy, true);
      const turned = row.terms.expiresAt === terms.expiresAt;
      assert.deepEqual(row.terms, turned ? terms : old.terms);
      assert.equal(
        row.stored.snapshot.state,
        turned ? SESSION_STATES.OPENING : old.stored?.snapshot.state,
      );
      assert.equal(
        BigInt(batchSessionSpent(row.stored)) +
          BigInt(row.priorSpentAtomic ?? '0'),
        40n,
      );
      read.push(turned);
    }
    assert.deepEqual(read, [false, false, true, true]);
  });
