import assert from 'node:assert/strict';
import test from 'node:test';

import { knownTotal } from '@gyblos/desktop/composer-funding';

const known = {
  balanceAtomic: '5',
  heldAtomic: '2',
  channels: 'a',
  since: 1,
  deposited: false,
};
const reading = {
  balanceAtomic: '5',
  heldAtomic: '2',
  openingAtomic: '3',
  channels: 'a',
  since: 2,
  agreed: true,
  returning: false,
};
const deposited = { ...known, deposited: true };

void test('a Total is kept while the deposit is in the wallet and once it left', () => {
  assert.equal(knownTotal(known, reading), known);
  assert.deepEqual(
    knownTotal(known, { ...reading, balanceAtomic: '2' }),
    deposited,
  );
  assert.equal(
    knownTotal(deposited, { ...reading, balanceAtomic: '2' }),
    deposited,
  );
});

void test('a Total is forgotten when anything besides the deposit moved', () => {
  const moved = {
    'a deposit larger than the wallet': { openingAtomic: '6' },
    'another amount left the wallet': { balanceAtomic: '1' },
    'money arrived': { balanceAtomic: '6' },
    'the channels hold another amount': { heldAtomic: '1' },
    'another channel holds the same amount': { channels: 'b' },
    'a channel is returning its money': { returning: true },
  };
  for (const [name, change] of Object.entries(moved))
    assert.equal(knownTotal(known, { ...reading, ...change }), null, name);
  assert.equal(knownTotal(deposited, reading), null, 'the deposit came back');
  assert.equal(knownTotal(null, reading), null, 'nothing was confirmed before');
});

void test('only an agreed reading confirms a Total, and each new one renews it', () => {
  const settled = { ...reading, openingAtomic: '0' };
  assert.equal(knownTotal(known, { ...settled, agreed: false }), known);
  assert.equal(knownTotal(null, { ...settled, agreed: false }), null);
  assert.equal(knownTotal(known, { ...settled, since: 1 }), known);
  assert.deepEqual(knownTotal(known, settled), { ...known, since: 2 });
});
