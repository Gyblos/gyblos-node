import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { managedBuyer } from '@gyblos/gateway/host';
import {
  approvalFor,
  type ManagedPrice,
} from '@gyblos/gateway/managed-pricing';

import { asMap } from '../support/gateway';
import { connect } from './gateway-workerd-client';
import type { startWorker } from './gateway-workerd-runtime';
import type { Charge } from './managed-channel-invoice';
import type { managedChannelPeer } from './managed-channel-peer';
import { readApproval } from './managed-channel-worker';

type Edge = Awaited<ReturnType<typeof startWorker>>['edge'];
type Database = Awaited<ReturnType<Edge['getD1Database']>>;
type Peer = Awaited<ReturnType<typeof managedChannelPeer>>;

export async function attachBuyer(
  edge: Edge,
  slot: Parameters<typeof connect>[1] & { nativeCapacity: number },
  peer: Peer,
  cleanup: AsyncDisposableStack,
) {
  const buyer = managedBuyer(
    {
      GATEWAY_ACCOUNT: slot.id,
      GATEWAY_TOKEN: slot.secret,
      GATEWAY_MANAGED_BUYER_PORT: new URL(peer.url).port,
      GATEWAY_MANAGED_BUYER_KEY: peer.key,
      GATEWAY_MANAGED_MODELS: JSON.stringify([peer.model]),
      GATEWAY_MANAGED_CAPACITY: String(slot.nativeCapacity),
    },
    async (request) => {
      assert.equal(new URL(request.url).origin, peer.url);
      return fetch(request);
    },
  );
  cleanup.defer(() => buyer.close());
  const pipe = await connect(edge, slot, buyer.run);
  cleanup.defer(() => pipe.close());
  return buyer;
}

export async function fundLabAccount(
  db: Database,
  keyId: string,
  initial: number,
) {
  const ref = randomUUID();
  const seed = await db
    .prepare(
      "INSERT INTO credit_ledger (operation,owner,kind,ref,amount,available,held,created) SELECT ?,reference_id,'topup',?,?,?,0,? FROM apikey WHERE id=?",
    )
    .bind('topup/' + ref, ref, initial, initial, Date.now(), keyId)
    .run();
  assert.equal(seed.meta.changes, 1);
}

export async function checkStageLedger(
  db: Database,
  keyId: string,
  initial: number,
  lines: Charge[],
) {
  const entries = await db
    .prepare(
      'SELECT l.kind,l.ref,l.amount,l.available,l.held,m.ceiling FROM credit_ledger l JOIN apikey k ON k.reference_id=l.owner LEFT JOIN managed_calls m ON m.owner=l.owner AND m.key_id=k.id AND m.id=l.ref WHERE k.id=? ORDER BY l.seq',
    )
    .bind(keyId)
    .all();
  const rows = entries.results;
  assert.equal(rows.length, 1 + 2 * lines.length);
  const totals = await db
    .prepare(
      'SELECT (SELECT COUNT(*) FROM credit_ledger) events,(SELECT COUNT(*) FROM managed_calls) calls,(SELECT COUNT(*) FROM requests WHERE byok_operation IS NOT NULL) external,(SELECT COUNT(*) FROM credit_reviews) reviews',
    )
    .first();
  assert.ok(totals);
  assert.equal(totals.events, rows.length);
  assert.equal(totals.calls, lines.length);
  assert.equal(totals.external, 0);
  assert.equal(totals.reviews, 0);
  const [seed] = rows;
  assert.equal(seed?.kind, 'topup');
  assert.equal(seed.amount, initial);
  assert.equal(seed.available, initial);
  assert.equal(seed.held, 0);
  let balance = initial;
  for (const [i, line] of lines.entries()) {
    const hold = rows[2 * i + 1];
    const capture = rows[2 * i + 2];
    assert.ok(
      hold && capture && hold.ref === line.id && capture.ref === line.id,
    );
    assert.equal(hold.kind, 'hold');
    assert.equal(hold.amount, hold.ceiling);
    assert.ok(typeof hold.amount === 'number' && hold.amount >= line.cost);
    assert.equal(hold.held, hold.amount);
    assert.equal(hold.available, balance - hold.amount);
    balance -= line.cost;
    assert.equal(capture.kind, 'capture');
    assert.equal(capture.amount, line.cost);
    assert.equal(capture.available, balance);
    assert.equal(capture.held, 0);
  }
}

export async function checkApprovals(
  db: Database,
  buyer: ReturnType<typeof managedBuyer>,
  peer: Peer,
  price: ManagedPrice & { alias: string; model: string },
  lines: Charge[],
  signal: AbortSignal,
) {
  const recovered = [];
  const lookup = db.prepare(
    'SELECT approved,cumulative,deposit,cost,input,cached_input,output,input_rate,cached_input_rate,output_rate FROM managed_calls WHERE id=? AND seller=? AND alias=? AND model=? AND transport=? AND resolved IS NOT NULL',
  );
  for (const line of lines) {
    const stored = await lookup
      .bind(line.id, peer.seller, price.alias, price.model, 'native')
      .first();
    assert.ok(stored);
    assert.equal(stored.cost, line.cost);
    assert.equal(stored.input, line.counts.input);
    assert.equal(stored.output, line.counts.output);
    assert.equal(stored.input_rate, price.inputAtomicPerMtok);
    assert.equal(stored.output_rate, price.outputAtomicPerMtok);
    assert.equal(stored.cached_input, line.counts.cachedInputTokens ?? null);
    assert.equal(
      stored.cached_input_rate,
      price.cachedInputAtomicPerMtok ?? null,
    );
    assert.equal(stored.approved, String(line.approved));
    const receipt = await readApproval(buyer, peer, price, line.id, signal);
    assert.equal(receipt.status, 200);
    const frame = await asMap(receipt);
    assert.equal(frame.lineId, line.id);
    const verified = approvalFor(frame, price, price.maxOutputTokens);
    assert.equal(verified.input, line.counts.input);
    assert.equal(verified.output, line.counts.output);
    assert.equal(verified.cachedInputTokens, line.counts.cachedInputTokens);
    assert.equal(verified.costMicros, line.cost);
    assert.equal(verified.approvedAtomic, stored.approved);
    const { cumulativeAtomic, depositAtomic } = verified;
    assert.equal(cumulativeAtomic, stored.cumulative);
    assert.equal(depositAtomic, stored.deposit);
    recovered.push({ ...line, cumulativeAtomic, depositAtomic });
  }
  return recovered;
}
