import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import {
  batchSellerBuyerPaths,
  batchSellerPathsIn,
} from '@gyblos/config/home-payments';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import {
  chargeQuestion,
  parsed,
  sharedChannelRig,
  TWIN_ID,
  TWIN_LIFETIME_MS,
  type ChannelIdentity,
} from '../support/shared-channel';

type Rig = Awaited<ReturnType<typeof sharedChannelRig>>;

async function unfundedRecord(rig: Rig, twin: ChannelIdentity) {
  const registry = await rig.registry('unfunded');
  rig.dropDeposits(true);
  const session = await registry
    .backend(TWIN_ID)
    .create(twin.terms, twin.payload);
  await assert.rejects(session.open(twin.payload));
  rig.dropDeposits(false);
  await session.dispose();
  await registry.dispose();
  return readFile(
    batchSellerBuyerPaths(
      batchSellerPathsIn({ GYBLOS_HOME: join(rig.root, 'unfunded') }),
      TWIN_ID,
    ).state,
    'utf8',
  );
}

async function storeTwin(rig: Rig, record: object) {
  const other = batchSellerBuyerPaths(rig.paths, TWIN_ID);
  await mkdir(other.directory, { recursive: true, mode: 0o700 });
  await writeFile(other.state, JSON.stringify(record), { mode: 0o600 });
  const index = parsed(await readFile(rig.paths.state, 'utf8'));
  assert.ok('entries' in index && Array.isArray(index.entries));
  await writeFile(
    rig.paths.state,
    JSON.stringify({
      ...index,
      entries: [
        ...index.entries,
        { buyerNodeId: TWIN_ID, legacy: false, prepared: null },
      ],
    }),
    { mode: 0o600 },
  );
}

type Session = Awaited<ReturnType<Rig['serve']>>;
async function storedTwice(
  t: TestContext,
  record: (rig: Rig, twin: ChannelIdentity) => Promise<object>,
  before?: (rig: Rig, session: Session) => Promise<void>,
  unreadable = false,
) {
  const rig = await sharedChannelRig(t);
  const { terms } = rig.owner;
  const twin = await rig.twin();
  const stored = await record(rig, twin);
  let registry = await rig.registry();
  const opened = await rig.serve(registry, rig.owner);
  await chargeQuestion(opened, rig.owner, '500');
  await before?.(rig, opened);
  await opened.dispose();
  await registry.dispose();
  await storeTwin(rig, stored);
  const { state: path } = batchSellerBuyerPaths(rig.paths, TWIN_ID);
  if (unreadable) await chmod(path, 0o000);
  registry = await rig.registry();
  if (unreadable) await chmod(path, 0o600);
  const paid = await registry.backend(terms.buyerNodeId).create(terms);
  t.after(paid.dispose);
  const double = await registry.backend(TWIN_ID).create(twin.terms);
  t.after(double.dispose);
  return {
    rig,
    registry,
    paid,
    double,
    async refused(session: typeof paid, peer: string) {
      await assert.rejects(
        session.reserve(
          {
            requestId: '2'.repeat(32),
            requestDigest: '2'.repeat(64),
            maxAtomic: '1',
          },
          peer,
        ),
        { code: SESSION_CODES.CLOSED },
      );
    },
    async bothEnded() {
      rig.vm.expire();
      for (let poll = 0; poll < 3; poll++) {
        await double.tick().catch(() => undefined);
        await paid.tick().catch(() => undefined);
        rig.vm.expire();
      }
      assert.deepEqual(await registry.list(), []);
    },
  };
}

void test('an identity that still waits for a channel of another one, stored by an older seller, does not disturb it', async (t) => {
  const { rig, paid, double, refused, bothEnded } = await storedTwice(
    t,
    async (shared, twin) => parsed(await unfundedRecord(shared, twin)),
  );
  await refused(double, TWIN_ID);
  await chargeQuestion(paid, rig.owner, '400', '3');
  rig.advance(TWIN_LIFETIME_MS + 1);
  await assert.rejects(double.tick(), { code: SESSION_CODES.UNVERIFIED });
  await paid.close();
  assert.equal(await rig.spent(), 900n);
  await bothEnded();
});

for (const state of [SESSION_STATES.OPEN, SESSION_STATES.CLOSING])
  void test(`a channel stored twice by an older seller, the second time unused and ${state}, closes at the signed total at the next check`, async (t) => {
    const { rig, paid, double, refused, bothEnded } = await storedTwice(
      t,
      async (shared, twin) => ({
        ...parsed(await unfundedRecord(shared, twin)),
        state,
      }),
    );
    await refused(double, TWIN_ID);
    await refused(paid, rig.owner.terms.buyerNodeId);
    await assert.rejects(double.tick(), { code: SESSION_CODES.UNVERIFIED });
    assert.equal(await rig.spent(), 1000n);
    assert.equal((await paid.tick())?.chargedAtomic, '500');
    assert.equal(await rig.spent(), 500n);
    await bothEnded();
  });

for (const first of ['the lower', 'the higher'])
  void test(`a channel stored twice by an older seller and served to both closes at the higher total when ${first} one closes it`, async (t) => {
    const { rig, paid, double, refused, bothEnded } = await storedTwice(
      t,
      async (shared, twin) => parsed(await shared.servedRecord(twin)),
    );
    await refused(double, TWIN_ID);
    await refused(paid, rig.owner.terms.buyerNodeId);
    await (first === 'the lower' ? paid : double).tick();
    assert.equal(await rig.spent(), 700n);
    await bothEnded();
  });

for (const [question, stored] of Object.entries({
  'an unanswered question': {
    requests: {
      ['2'.repeat(32)]: {
        requestId: '2'.repeat(32),
        requestDigest: '2'.repeat(64),
        maxAtomic: '10',
        bill: null,
        accepted: false,
      },
    },
  },
  'a question that was not charged': {
    releasedRequests: { ['2'.repeat(32)]: '2'.repeat(64) },
  },
}))
  void test(`a session of an older seller with ${question} gives its place back when the channel of another one ends`, async (t) => {
    const { rig, paid, bothEnded } = await storedTwice(
      t,
      async (shared, twin) => ({
        ...parsed(await unfundedRecord(shared, twin)),
        state: SESSION_STATES.OPEN,
        ...stored,
      }),
    );
    await paid.close();
    assert.equal(await rig.spent(), 500n);
    await bothEnded();
  });

void test('an identity that lost its deposit to another one opens again at the same seller', async (t) => {
  const { rig, registry, paid, double, bothEnded } = await storedTwice(
    t,
    async (shared, twin) => ({
      ...parsed(await unfundedRecord(shared, twin)),
      state: SESSION_STATES.OPEN,
    }),
  );
  await double.tick().catch(() => undefined);
  await paid.close();
  await bothEnded();
  await double.dispose();
  const next = await rig.renewed();
  const backend = registry.backend(TWIN_ID);
  assert.ok(backend.renew);
  await backend.renew('', next.terms, next.payload);
  const again = await backend.create(next.terms, next.payload);
  t.after(again.dispose);
  assert.equal((await again.open(next.payload)).state, SESSION_STATES.OPEN);
});

void test('a session that could not be read when the seller started still counts for the highest total', async (t) => {
  const { rig, paid, bothEnded } = await storedTwice(
    t,
    async (shared, twin) => parsed(await shared.servedRecord(twin)),
    undefined,
    true,
  );
  assert.equal((await paid.close()).channelId, paid.snapshot().channelId);
  assert.equal(await rig.spent(), 700n);
  await bothEnded();
});

void test('a close that an older seller started at its own total is sent again at the higher one', async (t) => {
  const closing = async (rig: Rig, twin: ChannelIdentity) =>
    parsed(await rig.servedRecord(twin));
  const { rig, paid, registry, bothEnded } = await storedTwice(
    t,
    closing,
    async (shared, session) => {
      shared.dropDeposits(true);
      await assert.rejects(session.close());
      shared.dropDeposits(false);
    },
  );
  assert.equal(paid.snapshot().state, SESSION_STATES.CLOSING);
  await paid.tick();
  assert.equal(await rig.spent(), 700n);
  await bothEnded();
  assert.deepEqual(await registry.list(), []);
});
