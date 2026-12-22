import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  composerFigures,
  MONEY_AGREEMENT,
  moneyAgreement,
} from '@gyblos/desktop/composer-funding';

const CAP = { spentAtomic: '1000000', limitAtomic: '4000000' };

void test('Available is the wallet balance and open channels are never subtracted from it', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '1000000',
    cap: null,
    blocked: false,
  });
  assert.equal(figures.available, '2.00');
  assert.equal(figures.held, '1.00');
  assert.equal(figures.total, '3.00');
});

void test('an unknown wallet balance shows no figure, never zero', () => {
  const figures = composerFigures({
    balanceAtomic: null,
    heldAtomic: '1000000',
    cap: null,
    blocked: false,
  });
  assert.equal(figures.available, null);
  assert.equal(figures.total, null);
  assert.equal(figures.held, '1.00');
});

void test('unknown open channels leave Total unknown while Available stays known', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: null,
    cap: null,
    blocked: false,
  });
  assert.equal(figures.available, '2.00');
  assert.equal(figures.held, null);
  assert.equal(figures.total, null);
});

void test('no cap shows no chat limit item instead of an unavailable notice', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '0',
    cap: null,
    blocked: false,
  });
  assert.equal(figures.limit, null);
});

void test('a zero limit shows Free models only in the composer', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '0',
    cap: { spentAtomic: '0', limitAtomic: '0' },
    blocked: false,
  });
  assert.deepEqual(figures.limit, { freeOnly: true });
});

void test('a cap shows the percentage of the limit that is used', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '0',
    cap: CAP,
    blocked: false,
  });
  assert.deepEqual(figures.limit, { percent: 25 });
});

void test('the percentage stops at 100 when spending passes the limit', () => {
  const figures = composerFigures({
    balanceAtomic: '0',
    heldAtomic: '0',
    cap: { spentAtomic: '9000000', limitAtomic: '4000000' },
    blocked: false,
  });
  assert.deepEqual(figures.limit, { percent: 100 });
});

void test('blocked spending asks the buyer to review the payment', () => {
  const figures = composerFigures({
    balanceAtomic: '2000000',
    heldAtomic: '0',
    cap: CAP,
    blocked: true,
  });
  assert.deepEqual(figures.limit, { review: true });
});

void test('a deposit that is opening is named as opening and leaves Total unknown instead of missing', () => {
  const opening = composerFigures({
    balanceAtomic: '0',
    heldAtomic: '0',
    openingAtomic: '2000000',
    cap: null,
    blocked: false,
  });
  assert.equal(opening.available, '0.00');
  assert.equal(opening.held, '2.00 opening');
  assert.equal(opening.total, null);
  const mixed = composerFigures({
    balanceAtomic: '0',
    heldAtomic: '750000',
    openingAtomic: '1000000',
    cap: null,
    blocked: false,
  });
  assert.equal(mixed.held, '0.75 + 1.00 opening');
  assert.equal(mixed.total, null);
});

void test('Total waits for a balance read that started after the channel money changed', () => {
  const read = {
    balanceAtomic: '2000000',
    since: 3,
    failedAfter: null,
    listedWith: '2000000',
    changedAfter: 0,
  };
  assert.equal(moneyAgreement(read), MONEY_AGREEMENT.AGREED);
  const changed = { ...read, changedAfter: 3 };
  assert.equal(moneyAgreement(changed), MONEY_AGREEMENT.SETTLING);
  assert.equal(
    moneyAgreement({ ...changed, failedAfter: 3 }),
    MONEY_AGREEMENT.UNREAD,
  );
  assert.equal(
    moneyAgreement({ ...changed, since: 4 }),
    MONEY_AGREEMENT.AGREED,
  );
  assert.equal(
    moneyAgreement({ ...read, listedWith: '3000000' }),
    MONEY_AGREEMENT.SETTLING,
  );
  assert.equal(
    moneyAgreement({ ...changed, balanceAtomic: null }),
    MONEY_AGREEMENT.AGREED,
  );
});
