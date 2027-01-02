import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import type { SessionRequest } from '@gyblos/protocol/payment-session';

import { channelWindow } from '../support/channel-ledger';
import { SeedPeer } from '../support/channel-seed-peer';

const steps = 200;
const initial = 100000n;

function random(seed: number) {
  let bits = seed;
  return (bound: number) => {
    bits ^= bits << 13;
    bits ^= bits >>> 17;
    bits ^= bits << 5;
    return (bits >>> 0) % bound;
  };
}

function scenario(seed: number) {
  const roll = random(seed);
  const width = 2 + roll(7);
  const ledger = channelWindow(initial, width);
  const active = new Map<string, SessionRequest>();
  let peer = new SeedPeer(width, String(initial));
  let pending: { id: string; digest: string; total: bigint } | undefined;
  let recharges = 0;
  let funding = initial;
  let next = 0;
  function admit() {
    ++next;
    const entry = {
      requestId: next.toString(16).padStart(32, '0'),
      requestDigest: next.toString(16).padStart(64, '0'),
      maxAtomic: String(10000 + roll(35000)),
    };
    const allowed = ledger.admit(entry);
    assert.equal(peer.admit(entry), allowed);
    if (allowed) active.set(entry.requestId, entry);
  }
  function choose() {
    const entries = [...active.values()].filter(
      (row) => row.requestId !== pending?.id,
    );
    const entry = entries[roll(entries.length)];
    assert.ok(entry);
    return entry;
  }
  async function send() {
    const entry = choose();
    const price = 1 + roll(Math.floor(Number(entry.maxAtomic) / 3));
    const cost = 3n * BigInt(price);
    const digest = await peer.send(entry.requestId, price);
    ledger.prepare(digest, [{ entry, cost }]);
    pending = {
      id: entry.requestId,
      digest,
      total: ledger.summary().paid + cost,
    };
  }
  async function acknowledge() {
    assert.ok(pending);
    await peer.acknowledge(pending.digest, pending.total);
    ledger.confirm(pending.digest, 1);
    active.delete(pending.id);
    pending = undefined;
  }
  function cancel() {
    const id = choose().requestId;
    ledger.end(id, 0n);
    peer.release(id);
    active.delete(id);
  }
  function recharge() {
    const amount = 50000 + roll(50000);
    peer.recharge(amount);
    ledger.recharge(BigInt(amount));
    funding += BigInt(amount);
    ++recharges;
  }
  async function restart() {
    peer = await peer.restart();
  }
  function close() {
    const state = ledger.summary();
    const expected = state.active === 0 ? funding - state.paid : undefined;
    assert.equal(peer.close(), expected);
  }
  function select(step: number) {
    const first = [
      admit,
      admit,
      send,
      restart,
      close,
      acknowledge,
      recharge,
      cancel,
    ];
    const fixed = first[step];
    if (fixed) return fixed;
    const { available, active: count } = ledger.summary();
    const remaining = steps - step;
    if (remaining === 1) return close;
    if (remaining <= count + 1) return pending ? acknowledge : cancel;
    const pick = roll(100);
    if (pick < 10) return restart;
    if (pick < 17 && count) return close;
    if (pending) return count > 1 && pick < 42 ? cancel : acknowledge;
    if (
      recharges < BATCH_SESSION_DEFAULTS.maxChannelTopUps &&
      (available < 10000n || pick < 22)
    )
      return recharge;
    if (count && (remaining === count + 2 || pick < 60))
      return pick < 36 ? cancel : send;
    if (remaining === count + 2) return restart;
    return admit;
  }
  return {
    select,
    check() {
      const expected = ledger.summary();
      const result = peer.summary();
      assert.deepEqual(result, expected);
      assert.equal(peer.full, expected.active === width);
      assert.equal(peer.heldAtomic + result.paid + result.available, funding);
      assert.equal(peer.approvedAtomic, pending?.total ?? expected.paid);
      const outstanding = peer.heldAtomic - (peer.approvedAtomic - result.paid);
      assert.ok(result.paid <= peer.approvedAtomic && outstanding >= 0n);
      assert.ok(peer.approvedAtomic + outstanding <= funding);
    },
    finish() {
      assert.equal(ledger.size(), 0);
      assert.equal(peer.close(), undefined);
    },
    dispose: ledger.close,
  };
}

void test('1,000 channel policy and wire schedules match SQLite after each of 200 actions', async (t) => {
  const counts = new Map<string, number>();
  for (let seed = 1; seed <= 1000; ++seed) {
    const run = scenario(seed);
    try {
      for (let step = 0; step < steps; ++step) {
        const action = run.select(step);
        try {
          await action();
          run.check();
          counts.set(action.name, (counts.get(action.name) ?? 0) + 1);
        } catch (cause) {
          throw new Error(
            `Seed ${seed}, step ${step + 1}, action ${action.name}`,
            { cause },
          );
        }
      }
      run.finish();
    } finally {
      run.dispose();
    }
  }
  assert.equal(counts.size, 7);
  t.diagnostic(JSON.stringify(Object.fromEntries(counts)));
});

void test('the independent ledger persists confirmed recharge and rejects a retired writer', async (t) => {
  const file = join(
    await mkdtemp(join(tmpdir(), 'gyb-channel-oracle-')),
    'ledger.sqlite',
  );
  const first = channelWindow(initial, 2, file);
  t.after(first.close);
  first.recharge(60000n);
  assert.throws(() => first.recharge(-1n));
  assert.equal(first.available(), 160000n);
  const reopened = channelWindow(160000n, 2, file);
  t.after(reopened.close);
  assert.throws(() => first.recharge(10000n), /retired writer/);
  assert.equal(reopened.available(), 160000n);
});
