import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  batchSessionObserver,
  createBatchBuyer,
  inspectBatchSession,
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
      const rpc =
        missing === 'copy'
          ? options.rpc
          : withLaterTopUp(
              options.rpc,
              before.snapshot.channelId,
              financial.terms.mint,
              false,
              missing,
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
        await financial.seller().close();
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
