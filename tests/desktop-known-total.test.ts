import assert from 'node:assert/strict';
import test from 'node:test';

import { refundUnseen } from '@gyblos/desktop/composer-funding';

void test('a refund is recognized while the channel that paid it is still listed', () => {
  const row = (channelId: string, depositAtomic: string, usedAtomic = '0') => ({
    channelId,
    depositAtomic,
    usedAtomic,
  });
  const a = row('a', '10', '2');
  const b = row('b', '5');
  const last = { balanceAtomic: '20', landed: [a, b] };
  const cases: [string, string, (typeof a)[], boolean][] = [
    ['nothing moved', '20', [a, b], false],
    ['the unspent part of one channel arrived', '28', [a, b], true],
    ['both refunds arrived together', '33', [a, b], true],
    ['one refund is listed and the other is not', '33', [b], true],
    ['the refund arrived and its channel is gone', '28', [b], false],
    ['another amount arrived', '27', [a, b], false],
    ['money left the wallet', '12', [a, b], false],
    ['a new channel took its deposit', '17', [a, b, row('c', '3')], false],
    ['a refund paid for a new channel', '25', [a, b, row('c', '3')], true],
    ['a question was charged', '20', [row('a', '10', '4'), b], false],
    [
      'the last charge came with the refund',
      '26',
      [row('a', '10', '4'), b],
      true,
    ],
  ];
  for (const [name, balanceAtomic, landed, unseen] of cases)
    assert.equal(refundUnseen(last, { balanceAtomic, landed }), unseen, name);
});

void test('many open channels never make the refund check slow', () => {
  const landed = Array.from({ length: 200 }, (_, index) => ({
    channelId: String(index),
    depositAtomic: String(1_000_000 + index * index * 7),
    usedAtomic: '0',
  }));
  const started = performance.now();
  refundUnseen(
    { balanceAtomic: '0', landed },
    { balanceAtomic: '100000003', landed },
  );
  assert.ok(performance.now() - started < 1000);
});
