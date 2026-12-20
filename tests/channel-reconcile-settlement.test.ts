import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getTransactionDecoder } from '@solana/kit';

import {
  batchSessionObserver,
  createBatchBuyer,
  inspectBatchSession,
  proveUnsentBatchOpening,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { ABSENCE_PREPARATIONS, batchAbsenceRig } from './support/batch-absence';
import {
  OFFLINE_RPC_URL,
  withLaterTopUp,
  withRpc,
} from './support/unsent-opening';

for (const writer of ['seller', 'buyer', 'recovery'] as const) {
  for (const missing of [
    'copy',
    'pre',
    'post',
    'owner',
    'mint',
    'channelKey',
    'missingErr',
    'invalidErr',
    'ownerSpace',
    'mintSpace',
    'contradiction',
    'invalidStatus',
    'replayedClose',
    'secondarySignature',
    'absentSignature',
  ] as const) {
    if (writer === 'recovery' && missing === 'copy') continue;
    void test(`${writer} rejects ${missing === 'copy' ? 'a copied settlement without history' : 'ambiguous ' + missing + ' in a receipt after the close'}`, async (t) => {
      const rig = await batchAbsenceRig(t, ABSENCE_PREPARATIONS.LANDED);
      const { financial, options } = rig;
      t.after(() => financial.dispose());
      const paths =
        writer === 'seller'
          ? financial.sellerOptions.paths
          : options.paths.legacy;
      const before = await inspectBatchSession(paths);
      assert.ok(before);
      let replayed: string | undefined;
      let transaction: string | undefined;
      const rpc =
        missing === 'copy'
          ? options.rpc
          : withLaterTopUp(
              options.rpc,
              before.snapshot.channelId,
              financial.terms.mint,
              false,
              missing,
              (signature) => {
                replayed = signature;
              },
            );
      const observer = batchSessionObserver({
        paths,
        terms: financial.terms,
        rpcUrl: OFFLINE_RPC_URL,
        rpc,
      });
      let observed = false;
      const observe = async (id: string) => {
        const found = await observer.settlement(id);
        assert.ok(found);
        assert.equal(found.channelId, before.snapshot.channelId);
        assert.ok(Object.isFrozen(found));
        transaction = found.transaction;
        observed = true;
        return missing === 'copy' ? { ...found } : found;
      };
      const unverified = { code: SESSION_CODES.UNVERIFIED };
      if (writer === 'seller') {
        delete financial.sellerOptions.pollMs;
        financial.sellerOptions.observe = async (id) =>
          (await financial.observe(id)) ? observe(id) : undefined;
        await financial.restart();
        await assert.rejects(financial.seller().close(), unverified);
      } else {
        await financial.restart();
        transaction = (await financial.seller().close()).transaction;
        if (writer === 'buyer') {
          const buyer = await createBatchBuyer(financial.buyerOptions);
          t.after(() => buyer.dispose());
          await assert.rejects(buyer.reconcile(observe), unverified);
        } else {
          options.rpc = rpc;
          const budget = await rig.budget();
          const [result] = await rig.recover();
          assert.equal(result?.failure, SESSION_CODES.UNVERIFIED);
          assert.deepEqual(await rig.budget(), budget);
          assert.equal(rig.signs(), 0);
        }
      }
      if (writer !== 'recovery') assert.ok(observed);
      if (
        missing === 'replayedClose' ||
        missing === 'secondarySignature' ||
        missing === 'absentSignature'
      ) {
        assert.ok(replayed);
        assert.equal(replayed, transaction);
      }
      const after = await inspectBatchSession(paths);
      assert.ok(after);
      assert.notEqual(after.snapshot.state, SESSION_STATES.CLOSED);
      assert.equal(after.settled, undefined);
    });
  }
}

void test('an injected opening with contradictory status cannot attest a close', async (t) => {
  const { financial, options } = await batchAbsenceRig(
    t,
    ABSENCE_PREPARATIONS.LANDED,
  );
  t.after(() => financial.dispose());
  await financial.restart();
  const closed = await financial.seller().close();
  let checked = false;
  const rpc = withRpc(options.rpc, {
    getTransaction: (
      ...args: Parameters<typeof options.rpc.getTransaction>
    ) => ({
      send: async () => {
        const found = await options.rpc.getTransaction(...args).send();
        if (found?.meta && Array.isArray(found.transaction)) {
          checked = true;
          return {
            ...found,
            meta: { ...found.meta, status: { Err: 'BlockhashNotFound' } },
          };
        }
        return found;
      },
    }),
  });
  const observer = batchSessionObserver({
    paths: options.paths.legacy,
    terms: financial.terms,
    rpcUrl: OFFLINE_RPC_URL,
    rpc,
  });
  assert.equal(await observer.settlement(closed.channelId), undefined);
  assert.ok(checked);
});

for (const variant of [
  'different',
  'secondary',
  'missing',
  'malformed wire',
  'wrong encoding',
  'checkpoint',
  'matching',
]) {
  void test(`opening evidence checks the first signature (${variant})`, async (t) => {
    const { financial, options } = await batchAbsenceRig(
      t,
      ABSENCE_PREPARATIONS.LANDED,
    );
    t.after(() => financial.dispose());
    await financial.restart();
    const paths = options.paths.legacy;
    const before = await inspectBatchSession(paths);
    assert.ok(before);
    const channelId = before.snapshot.channelId;
    const observe = (rpc: typeof options.rpc) =>
      batchSessionObserver({
        paths,
        terms: financial.terms,
        rpcUrl: OFFLINE_RPC_URL,
        rpc,
      });
    if (variant === 'checkpoint')
      assert.equal(await observe(options.rpc).settlement(channelId), undefined);
    const closed = await financial.seller().close();
    let checked = false;
    const rpc = withRpc(options.rpc, {
      getTransaction: (
        ...args: Parameters<typeof options.rpc.getTransaction>
      ) => ({
        send: async () => {
          const found = await options.rpc.getTransaction(...args).send();
          if (!found || !Array.isArray(found.transaction)) return found;
          const wire = Buffer.from(found.transaction[0], 'base64');
          if (wire[0] !== 2) return found;
          const decoder = getTransactionDecoder();
          const expected = Buffer.from(decoder.decode(wire).messageBytes);
          if (variant === 'secondary') wire.copyWithin(65, 1, 65);
          if (['secondary', 'different', 'checkpoint'].includes(variant))
            wire.fill(11, 1, 65);
          if (variant === 'missing') wire.fill(0, 1, 65);
          assert.deepEqual(
            Buffer.from(decoder.decode(wire).messageBytes),
            expected,
          );
          checked = true;
          const body =
            wire.toString('base64') + (variant === 'malformed wire' ? '!' : '');
          return {
            ...found,
            transaction: [
              body,
              variant === 'wrong encoding' ? 'base58' : 'base64',
            ],
          };
        },
      }),
    });
    const observed = await observe(rpc).settlement(channelId);
    assert.ok(checked);
    assert.equal(
      observed?.transaction,
      variant === 'matching' ? closed.transaction : undefined,
    );
    const after = await inspectBatchSession(paths);
    assert.equal(after?.settled, undefined);
    assert.equal(after?.notCreated, undefined);
  });
}

void test('a replayed receipt cannot release an opening refund', async (t) => {
  const { financial, options } = await batchAbsenceRig(
    t,
    ABSENCE_PREPARATIONS.LANDED,
  );
  t.after(() => financial.dispose());
  await financial.restart();
  const closed = await financial.seller().close();
  let replayed: string | undefined;
  const rpc = withLaterTopUp(
    options.rpc,
    closed.channelId,
    financial.terms.mint,
    false,
    'replayedClose',
    (id) => {
      replayed = id;
    },
  );
  const release = t.mock.fn(async () => true);
  const proven = await proveUnsentBatchOpening(
    {
      pool: options.paths,
      row: {
        terms: financial.terms,
        legacy: true,
        ready: true,
        requestId: null,
        uncertain: false,
        refundedAtomic: '0',
        stored: undefined,
      },
      now: options.now,
      rpcUrl: OFFLINE_RPC_URL,
      rpc,
      flights: new Map(),
      release,
    },
    t.signal,
  );
  assert.equal(replayed, closed.transaction);
  assert.equal(proven, false);
  assert.equal(release.mock.callCount(), 0);
  const journal = await inspectBatchSession(options.paths.legacy);
  assert.ok(journal);
  assert.equal(journal.settled, undefined);
  assert.ok(!journal.notCreated && !journal.openingReturned);
});
