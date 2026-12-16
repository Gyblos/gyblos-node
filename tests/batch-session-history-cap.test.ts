import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_RENEWAL_STATE,
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

type Rig = Awaited<ReturnType<typeof sessionRig>>;

async function withHistoryLimit<T>(limit: number, run: () => Promise<T>) {
  const current = BATCH_RENEWAL_STATE.maxHistory;
  Object.assign(BATCH_RENEWAL_STATE, { maxHistory: limit });
  try {
    return await run();
  } finally {
    Object.assign(BATCH_RENEWAL_STATE, { maxHistory: current });
  }
}

async function freshRig() {
  const rig = await sessionRig();
  await rig.dispose();
  return rig;
}

function observerFor(rig: Rig) {
  return async (channelId: string) => {
    const found = await rig.sellerOptions.observe(channelId);
    return found?.channelId === channelId ? found : undefined;
  };
}

function nextTerms(terms: PaymentSessionTerms): PaymentSessionTerms {
  return { ...terms, expiresAt: terms.expiresAt + 1 };
}

async function closeChannel(rig: Rig, terms: PaymentSessionTerms) {
  const buyer = await createBatchBuyer({ ...rig.buyerOptions, terms });
  const seller = await createBatchSeller({
    ...rig.sellerOptions,
    terms,
    observe: observerFor(rig),
  });
  await seller.open(await buyer.open());
  const settlement = await seller.close();
  await buyer.reconcile(rig.sellerOptions.observe);
  await buyer.dispose();
  await seller.dispose();
  return settlement.channelId;
}

async function renewBoth(
  rig: Rig,
  channelId: string,
  terms: PaymentSessionTerms,
) {
  for (const paths of [rig.buyerOptions.paths, rig.sellerOptions.paths]) {
    await renewBatchSession({
      paths,
      expectedChannelId: channelId,
      terms,
      now: rig.now,
      observe: observerFor(rig),
    });
  }
}

async function renewGenerations(rig: Rig, count: number) {
  let terms = rig.terms;
  for (let index = 0; index < count; index++) {
    const channelId = await closeChannel(rig, terms);
    terms = nextTerms(terms);
    await renewBoth(rig, channelId, terms);
  }
  return terms;
}

async function historyLength(path: string) {
  const record = JSON.parse(await readFile(path, 'utf8'));
  return record.history.length;
}

void test('a renewal refuses when the closed journal leaves no room for one worst-case generation', async () => {
  const rig = await freshRig();
  const channelId = await closeChannel(rig, rig.terms);
  const closed = await readFile(rig.buyerOptions.paths.state, 'utf8');
  const record = JSON.parse(closed);
  record.pending.padding = 'x'.repeat(
    BATCH_SESSION_DEFAULTS.stateBytes -
      Math.floor(BATCH_RENEWAL_STATE.generationBytes / 2) -
      Buffer.byteLength(closed) -
      256,
  );
  const padded = JSON.stringify(record);
  await writeFile(rig.buyerOptions.paths.state, padded);
  await assert.rejects(
    renewBatchSession({
      paths: rig.buyerOptions.paths,
      expectedChannelId: channelId,
      terms: nextTerms(rig.terms),
      now: rig.now,
      observe: observerFor(rig),
    }),
    { code: SESSION_CODES.LIMIT },
  );
  assert.equal(await readFile(rig.buyerOptions.paths.state, 'utf8'), padded);
});

void test('the renewal history limit is 32 generations', () => {
  assert.equal(BATCH_RENEWAL_STATE.maxHistory, 32);
});

void test('a closed journal at the full limit reports the full-journal refusal as well as the renewal limit', async () => {
  const rig = await freshRig();
  await closeChannel(rig, rig.terms);
  const closed = await readFile(rig.buyerOptions.paths.state, 'utf8');
  const record = JSON.parse(closed);
  record.pending.padding = 'x'.repeat(
    BATCH_SESSION_DEFAULTS.stateBytes -
      Math.floor(BATCH_RENEWAL_STATE.generationBytes / 2) -
      Buffer.byteLength(closed),
  );
  await writeFile(rig.buyerOptions.paths.state, JSON.stringify(record));
  const stored = await inspectBatchSession(rig.buyerOptions.paths);
  assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(stored?.renewalFullReached, true);
  assert.equal(stored?.renewalLimitReached, true);
});

void test('an open channel whose settlement would take it past the byte reserve reports the renewal limit before it closes', async () => {
  const rig = await freshRig();
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    terms: rig.terms,
  });
  const seller = await createBatchSeller({
    ...rig.sellerOptions,
    terms: rig.terms,
    observe: observerFor(rig),
  });
  await seller.open(await buyer.open());
  await buyer.dispose();
  await seller.dispose();
  const open = await readFile(rig.buyerOptions.paths.state, 'utf8');
  const record = JSON.parse(open);
  record.pending.padding = 'x'.repeat(
    BATCH_SESSION_DEFAULTS.stateBytes -
      BATCH_RENEWAL_STATE.generationBytes -
      BATCH_RENEWAL_STATE.closingBytes / 2 -
      Buffer.byteLength(open),
  );
  await writeFile(rig.buyerOptions.paths.state, JSON.stringify(record));
  const stored = await inspectBatchSession(rig.buyerOptions.paths);
  assert.equal(stored?.snapshot.state, SESSION_STATES.OPEN);
  assert.equal(stored?.renewalLimitReached, true);
  assert.equal(stored?.renewalFullReached, undefined);
});

void test('the 17th generation renews on the buyer and on the seller at the current limit', async () => {
  const rig = await freshRig();
  const terms = await renewGenerations(rig, 16);
  const channelId = await closeChannel(rig, terms);
  await renewBoth(rig, channelId, nextTerms(terms));
  assert.equal(await historyLength(rig.buyerOptions.paths.state), 17);
  assert.equal(await historyLength(rig.sellerOptions.paths.state), 17);
});

void test('a buyer on the 17th generation is refused by a seller on the old limit before any deposit', async () => {
  const rig = await freshRig();
  const terms = await renewGenerations(rig, 16);
  const channelId = await closeChannel(rig, terms);
  const next = nextTerms(terms);
  await renewBatchSession({
    paths: rig.buyerOptions.paths,
    expectedChannelId: channelId,
    terms: next,
    now: rig.now,
    observe: observerFor(rig),
  });
  const sellerBefore = await readFile(rig.sellerOptions.paths.state, 'utf8');
  const settlementsBefore = rig.calls.length;
  await withHistoryLimit(16, () =>
    assert.rejects(
      renewBatchSession({
        paths: rig.sellerOptions.paths,
        expectedChannelId: channelId,
        terms: next,
        now: rig.now,
        observe: observerFor(rig),
      }),
      { code: SESSION_CODES.LIMIT },
    ),
  );
  assert.equal(
    await readFile(rig.sellerOptions.paths.state, 'utf8'),
    sellerBefore,
  );
  assert.deepEqual(rig.calls.slice(settlementsBefore), []);
  assert.equal(await historyLength(rig.buyerOptions.paths.state), 17);
});

void test('a release on the old limit refuses a journal that already holds 17 generations', async () => {
  const rig = await freshRig();
  const terms = await renewGenerations(rig, 16);
  const channelId = await closeChannel(rig, terms);
  const next = nextTerms(terms);
  await renewBatchSession({
    paths: rig.buyerOptions.paths,
    expectedChannelId: channelId,
    terms: next,
    now: rig.now,
    observe: observerFor(rig),
  });
  await (
    await createBatchBuyer({ ...rig.buyerOptions, terms: next })
  ).dispose();
  await withHistoryLimit(16, () =>
    assert.rejects(createBatchBuyer({ ...rig.buyerOptions, terms: next }), {
      code: SESSION_CODES.UNAVAILABLE,
    }),
  );
});

void test('a release at the current limit refuses a journal that a higher limit wrote one generation past it', async () => {
  const rig = await freshRig();
  const limit = BATCH_RENEWAL_STATE.maxHistory;
  const terms = await renewGenerations(rig, limit);
  const channelId = await closeChannel(rig, terms);
  const next = nextTerms(terms);
  await withHistoryLimit(limit + 1, () =>
    renewBatchSession({
      paths: rig.buyerOptions.paths,
      expectedChannelId: channelId,
      terms: next,
      now: rig.now,
      observe: observerFor(rig),
    }),
  );
  await assert.rejects(createBatchBuyer({ ...rig.buyerOptions, terms: next }), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});
