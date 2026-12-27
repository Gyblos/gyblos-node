import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { FREE_EXECUTION_ADMISSION } from '@gyblos/core/constants';
import {
  FreeExecutionAdmission,
  FreeSellerLedger,
} from '@gyblos/core/free-admission';
import { FREE_EXECUTION_CODES } from '@gyblos/protocol/constants';
import {
  parseFreeExecutionRequest,
  type FreeExecutionRequest,
} from '@gyblos/protocol/free-execution';

const NOW = FREE_EXECUTION_ADMISSION.utcDayMs - 10;
const TOMORROW = FREE_EXECUTION_ADMISSION.utcDayMs + 10;
const INPUT = 4;
const RESERVED = 14;
const ROOMY = { dailyTokenCap: 1000, perBuyerCap: 1000 };
const BUSY = { code: FREE_EXECUTION_CODES.BUSY };
const CREDIT: NonNullable<FreeExecutionRequest['credit']> = {
  grant: 'synthetic-grant',
  useSignature: 'synthetic-signature',
};

async function requests() {
  const vector: { request: unknown } = JSON.parse(
    await readFile(
      new URL(
        import.meta.resolve('@gyblos/protocol/vectors/free-execution-v4.json'),
      ),
      'utf8',
    ),
  );
  const source = parseFreeExecutionRequest(vector.request);
  let sequence = 0;
  return (peer: string, issuedAt = NOW, credit?: typeof CREDIT) => {
    const requestId = (++sequence).toString(16).padStart(32, '0');
    return {
      ...source,
      requestId,
      input: { ...source.input, maxTokens: 10 },
      quote: {
        ...source.quote,
        offer: {
          ...source.quote.offer,
          buyerNodeId: peer.repeat(64),
          requestId,
          issuedAt,
          expiresAt: issuedAt + 1000,
        },
      },
      ...(credit && { credit }),
    };
  };
}
const ledger = (maxConcurrent: number, maxBuyers = 100) =>
  new FreeSellerLedger(NOW - 1, maxBuyers, maxConcurrent);

void test('free requests running together cannot pass the daily token cap', async () => {
  const request = await requests();
  const seller = ledger(4);
  const offer = new FreeExecutionAdmission(
    { dailyTokenCap: 2 * RESERVED, perBuyerCap: RESERVED },
    seller,
  );
  const first = offer.enter(request('a'), INPUT, NOW);
  offer.enter(request('b'), INPUT, NOW);
  assert.throws(() => offer.enter(request('c'), INPUT, NOW), {
    code: FREE_EXECUTION_CODES.DAILY_CAP,
  });
  first.complete(0);
  offer.enter(request('c'), INPUT, NOW);
  assert.throws(() => offer.enter(request('d'), INPUT, NOW), {
    code: FREE_EXECUTION_CODES.DAILY_CAP,
  });
});

void test('one buyer cannot pass its own share with requests running together', async () => {
  const request = await requests();
  const offer = new FreeExecutionAdmission(
    { dailyTokenCap: 1000, perBuyerCap: 2 * RESERVED },
    ledger(4),
  );
  offer.enter(request('a'), INPUT, NOW);
  const second = offer.enter(request('a'), INPUT, NOW);
  const third = request('a');
  assert.throws(() => offer.enter(third, INPUT, NOW), {
    code: FREE_EXECUTION_CODES.BUYER_CAP,
  });
  offer.enter(request('b'), INPUT, NOW);
  second.complete(6);
  assert.throws(() => offer.enter(request('a'), INPUT, NOW), {
    code: FREE_EXECUTION_CODES.BUYER_CAP,
  });
});

void test('a request refused by a cap takes no place from the others', async () => {
  const request = await requests();
  const seller = ledger(2);
  const full = new FreeExecutionAdmission(
    { dailyTokenCap: RESERVED - 1, perBuyerCap: RESERVED },
    seller,
  );
  const open = new FreeExecutionAdmission(ROOMY, seller);
  for (let index = 0; index < 5; index++)
    assert.throws(() => full.enter(request('a'), INPUT, NOW), {
      code: FREE_EXECUTION_CODES.DAILY_CAP,
    });
  open.enter(request('a'), INPUT, NOW);
  open.enter(request('b'), INPUT, NOW);
});

void test('every free offer of a seller counts against the same number of running requests', async () => {
  const request = await requests();
  const seller = ledger(2);
  const offers = [0, 1].map(() => new FreeExecutionAdmission(ROOMY, seller));
  const first = offers[0]!.enter(request('a'), INPUT, NOW);
  offers[1]!.enter(request('b'), INPUT, NOW);
  const waiting = request('c');
  for (const offer of offers)
    assert.throws(() => offer.enter(waiting, INPUT, NOW), BUSY);
  first.complete(1);
  first.complete(1);
  offers[1]!.enter(waiting, INPUT, NOW);
  assert.throws(() => offers[0]!.enter(request('d'), INPUT, NOW), BUSY);
});

void test('credit buyers running together cannot pass the daily buyer limit', async () => {
  const request = await requests();
  const offer = new FreeExecutionAdmission(ROOMY, ledger(4, 2));
  const credit = (peer: string) =>
    offer.enter(request(peer, NOW, CREDIT), INPUT, NOW);
  const first = credit('a');
  const second = credit('b');
  assert.throws(() => credit('c'), BUSY);
  assert.throws(() => offer.enter(request('c'), INPUT, NOW), BUSY);
  first.confirm();
  first.complete();
  second.complete();
  const third = credit('c');
  third.confirm();
  third.complete();
  assert.throws(() => credit('d'), BUSY);
  credit('a').complete();
});

void test('an unconfirmed credit request never removes a buyer already counted today', async () => {
  const request = await requests();
  const offer = new FreeExecutionAdmission(ROOMY, ledger(4, 1));
  offer.enter(request('a'), INPUT, NOW).complete(1);
  offer.enter(request('a', NOW, CREDIT), INPUT, NOW).complete();
  assert.throws(() => offer.enter(request('b'), INPUT, NOW), BUSY);
});

void test('two credit requests of one buyer keep it counted until neither needs the place', async () => {
  const request = await requests();
  const offer = new FreeExecutionAdmission(ROOMY, ledger(4, 1));
  const credit = (peer: string) =>
    offer.enter(request(peer, NOW, CREDIT), INPUT, NOW);
  const first = credit('a');
  const second = credit('a');
  first.complete();
  assert.throws(() => credit('b'), BUSY);
  second.complete();
  const other = credit('b');
  other.confirm();
  other.complete();
  assert.throws(() => credit('a'), BUSY);
});

void test('a credit request that ends after midnight does not change the new day', async () => {
  const request = await requests();
  const offer = new FreeExecutionAdmission(ROOMY, ledger(4, 1));
  const late = offer.enter(request('a', NOW, CREDIT), INPUT, NOW);
  offer.enter(request('a', TOMORROW), INPUT, TOMORROW).complete(1);
  late.complete();
  assert.throws(
    () => offer.enter(request('b', TOMORROW), INPUT, TOMORROW),
    BUSY,
  );
});
