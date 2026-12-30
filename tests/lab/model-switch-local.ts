import assert from 'node:assert/strict';
import { test } from 'node:test';

interface Turn {
  model: string;
  channel: string;
  openMs: number | null;
  firstTextMs: number;
  totalMs: number;
  available: bigint;
  charge: bigint;
  cumulative: bigint;
}

function checkSwitch(rows: Turn[], deposit: bigint) {
  const [a, b, again] = rows;
  assert.ok(a && b && again && rows.length === 3);
  assert.ok(a.model !== b.model && a.model === again.model);
  assert.deepEqual(rows.map((row) => row.available), [deposit, 0n, 0n]);
  for (const row of rows) {
    assert.ok(row.firstTextMs >= 0 && row.firstTextMs <= row.totalMs);
    assert.ok(row.charge > 0n && row.cumulative <= deposit);
  }
}

void test('the switch proof rejects a replacement channel, second deposit or lost charge on return', () => {
  const a = {
    model: 'a',
    channel: 'first',
    openMs: 0,
    firstTextMs: 10,
    totalMs: 20,
    available: 100n,
    charge: 4n,
    cumulative: 4n,
  };
  const b = { ...a, model: 'b', channel: 'second', available: 0n };
  const again = { ...a, openMs: null, available: 0n, cumulative: 8n };
  checkSwitch([a, b, again], 100n);
  for (const fault of [
    { channel: 'replacement' },
    { openMs: 0 },
    { cumulative: 4n },
    { available: 100n },
    { firstTextMs: 21 },
  ])
    assert.throws(() => checkSwitch([a, b, { ...again, ...fault }], 100n));
});
