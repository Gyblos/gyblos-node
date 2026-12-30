import assert from 'node:assert/strict';
import { access, rm } from 'node:fs/promises';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';

import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sellerPlaces } from '../support/seller-places';

const HOUR_MS = 3_600_000;

void test('an opening cut before the seller signs gives its place back at once', async (t) => {
  const places = await sellerPlaces(t);
  const before = places.rig.vm.sends();
  const connection = new AbortController();
  places.whileChecking(() => connection.abort());
  await assert.rejects(places.open(0, connection.signal));
  assert.equal(places.rig.vm.sends(), before, 'nothing was sent');
  assert.equal(await places.free(), true);
  await places.open(1);
  assert.equal(places.rig.vm.sends(), before + 1, 'the next buyer deposited');
});

void test('an opening whose terms expire while it is checked gives its place back at once', async (t) => {
  const places = await sellerPlaces(t);
  const before = places.rig.vm.sends();
  places.whileChecking(() => places.advance(HOUR_MS + 1));
  await assert.rejects(places.open(0));
  assert.equal(places.rig.vm.sends(), before, 'nothing was sent');
  assert.equal(await places.free(), true);
});

void test('a buyer cut while opening opens again at once with the same signed deposit', async (t) => {
  const places = await sellerPlaces(t);
  const before = places.rig.vm.sends();
  const connection = new AbortController();
  places.whileChecking(() => connection.abort());
  await assert.rejects(places.open(0, connection.signal));
  await places.open(0);
  assert.equal(places.rig.vm.sends(), before + 1, 'one deposit');
  assert.equal(await places.free(), false, 'its deposit holds the place');
});

void test('a place reserved by a seller killed before opening is free after it starts', async (t) => {
  const places = await sellerPlaces(t);
  const before = places.rig.vm.sends();
  await places.killedAfterReserving(0);
  assert.deepEqual(await places.seller().registry.list(), []);
  assert.equal(await places.free(), true);
  await places.open(0);
  assert.equal(places.rig.vm.sends(), before + 1, 'its buyer opens again');
});

void test('a reserved place that never opened is free when its terms expire', async (t) => {
  const places = await sellerPlaces(t);
  const [first] = places.rig.buyers;
  const { registry } = places.seller();
  const session = await registry
    .backend(first!.terms.buyerNodeId)
    .create(first!.terms, first!.payload);
  t.after(session.dispose);
  places.advance(HOUR_MS - 1);
  assert.equal(await places.free(), false, 'reserved until its terms expire');
  places.advance(1);
  assert.equal(await places.free(), true);
  await assert.rejects(session.open(first!.payload), {
    code: SESSION_CODES.CLOSED,
  });
});

void test('an opening cut after the seller signed keeps its place, and its deposit is adopted', async (t) => {
  const places = await sellerPlaces(t);
  const [first] = places.rig.buyers;
  const balance = await places.rig.vm.balance(first!.terms.buyer);
  const connection = new AbortController();
  places.whileSending(() => connection.abort());
  places.rig.vm.loseConfirmation(true);
  await assert.rejects(places.open(0, connection.signal));
  places.rig.vm.loseConfirmation(false);
  assert.equal(
    await places.rig.vm.balance(first!.terms.buyer),
    balance - BigInt(first!.terms.depositAtomic),
    'the deposit landed',
  );
  assert.equal(await places.free(), false);
  await assert.rejects(places.open(1), { code: SESSION_CODES.BUSY });
  places.advance(60_000);
  await places.restart();
  assert.equal(await places.free(), false, 'kept after a restart');
  await places.open(0);
  assert.equal(
    await places.rig.vm.balance(first!.terms.buyer),
    balance - BigInt(first!.terms.depositAtomic),
    'no second deposit',
  );
  assert.deepEqual(
    (await places.seller().registry.list()).map((row) => row.buyerNodeId),
    [first!.terms.buyerNodeId],
  );
});

void test('expired terms never free a place whose deposit reached the chain', async (t) => {
  const places = await sellerPlaces(t);
  places.rig.vm.loseConfirmation(true);
  await assert.rejects(places.open(0));
  places.advance(HOUR_MS + 1);
  assert.equal(await places.free(), false);
  await places.restart();
  assert.equal(await places.free(), false);
});

void test('a returning buyer cut while opening its next channel stops nobody and opens again', async (t) => {
  const places = await sellerPlaces(t);
  await places.returning(0);
  const before = places.rig.vm.sends();
  const connection = new AbortController();
  places.whileChecking(() => connection.abort());
  await assert.rejects(places.open(0, connection.signal));
  assert.equal(await places.free(), true);
  await places.open(0);
  assert.equal(places.rig.vm.sends(), before + 1, 'one deposit');
  await assert.rejects(places.open(1), { code: SESSION_CODES.BUSY });
  await places.restart();
  assert.equal(await places.free(), false, 'its deposit holds the place');
});

void test('a returning buyer whose next deposit fails before it is sent stops nobody', async (t) => {
  const places = await sellerPlaces(t);
  await places.returning(0);
  const before = places.rig.vm.sends();
  places.refuseSimulations(1);
  await assert.rejects(places.open(0));
  assert.equal(places.rig.vm.sends(), before, 'nothing was sent');
  assert.equal(await places.free(), true);
  await places.open(0);
  assert.equal(places.rig.vm.sends(), before + 1, 'one deposit');
  assert.equal(await places.free(), false);
  await places.restart();
  assert.equal(await places.free(), false, 'its deposit holds the place');
});

void test('a next channel that fails between its two checks gives its place back at once', async (t) => {
  for (let check = 1; ; check += 1) {
    const places = await sellerPlaces(t);
    await places.returning(0);
    const before = places.rig.vm.sends();
    let failed = false;
    places.beforeCheck(check, () => {
      failed = true;
      throw new Error('Synthetic failed read');
    });
    const opened = await places.open(0).then(
      () => true,
      () => false,
    );
    if (!failed) {
      assert.ok(opened && check > 3, 'every check was tried');
      return;
    }
    if (!opened && places.rig.vm.sends() === before)
      assert.equal(await places.free(), true, `check ${check}`);
    await places.restart();
  }
});

void test('a request cut before it runs takes no place', async (t) => {
  const places = await sellerPlaces(t);
  await places.returning(0);
  const request = await places.request(0);
  const connection = new AbortController();
  places.whileChecking(() => connection.abort());
  await assert.rejects(places.open(0, connection.signal));
  const again = new AbortController();
  const running = places
    .seller()
    .host.service.exchange(
      request,
      places.rig.buyers[0]!.terms.buyerNodeId,
      again.signal,
    );
  await turn();
  again.abort();
  await assert.rejects(running);
  assert.equal(await places.free(), true);
});

void test('a buyer kept in the old single session file opens there and the seller starts again', async (t) => {
  const places = await sellerPlaces(t);
  await places.returning(0);
  await places.moveToSingleSessionFile(0);
  const connection = new AbortController();
  places.whileChecking(() => connection.abort());
  await assert.rejects(places.open(0, connection.signal));
  assert.equal(await places.free(), true);
  await places.open(0);
  assert.equal(await places.free(), false, 'its deposit holds the place');
  await places.restart();
  assert.equal(await places.free(), false);
});

void test('a cut opening leaves no folder behind, and a used one keeps its record', async (t) => {
  const places = await sellerPlaces(t);
  const cut = async () => {
    const connection = new AbortController();
    places.whileChecking(() => connection.abort());
    await assert.rejects(places.open(0, connection.signal));
  };
  await cut();
  await assert.rejects(access(places.paths(0).directory), { code: 'ENOENT' });
  await places.returning(0);
  await cut();
  await access(places.paths(0).state);
});

void test('a seller that an older version left unable to start starts and serves everyone', async (t) => {
  const places = await sellerPlaces(t);
  await places.returning(0);
  const connection = new AbortController();
  places.whileChecking(() => connection.abort());
  await assert.rejects(places.open(0, connection.signal));
  await places.restartWithIndex(0);
  assert.equal(await places.free(), true);
  await places.open(0);
  await places.restart();
  assert.equal(await places.free(), false, 'its deposit holds the place');
});

void test('a row left over a record with a deposit is still refused at start', async (t) => {
  const places = await sellerPlaces(t);
  await places.open(0);
  await assert.rejects(places.restartWithIndex(0), {
    code: SESSION_CODES.UNVERIFIED,
  });
});

void test('a session that cannot close never hides why its opening failed', async (t) => {
  const failure = async (broken: boolean) => {
    const places = await sellerPlaces(t);
    places.breakClose(broken);
    places.refuseSimulations(1);
    const code = await places.open(0).then(
      () => assert.fail('The opening must fail'),
      (error: unknown) =>
        error instanceof BatchChannelError ? error.code : error,
    );
    places.breakClose(false);
    assert.equal(await places.free(), true);
    return code;
  };
  assert.equal(await failure(true), await failure(false));
});

void test('a place is given back even when its session cannot close', async (t) => {
  const places = await sellerPlaces(t);
  const [first] = places.rig.buyers;
  const session = await places
    .seller()
    .registry.backend(first!.terms.buyerNodeId)
    .create(first!.terms, first!.payload);
  await rm(places.paths(0).lock);
  await assert.rejects(session.dispose());
  assert.equal(await places.free(), true);
});
