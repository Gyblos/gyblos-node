import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { ROLE_DIRECTORIES } from '@gyblos/config';
import {
  batchPoolPathsIn,
  batchSellerPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  createBatchBuyer,
  inspectBatchSession,
  openBatchBuyerBackend,
  openBatchBuyerPool,
  openBatchSellerRegistry,
} from '@gyblos/payments-upto/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from '../support/batch-native';
import { withOpenAccount } from '../support/open-channel-account';
import { sessionNativeRpc } from '../support/session-native-rpc';
import { OFFLINE_RPC_URL, withRpc } from '../support/unsent-opening';

for (const side of Object.values(ROLE_DIRECTORIES)) {
  void test(`${side} renewal reads the final account again before rotating`, async (t) => {
    const now = () => 1800000000000;
    t.mock.method(Date, 'now', now);
    t.mock.method(globalThis, 'fetch', async () =>
      assert.fail('External RPC forbidden'),
    );
    const rig = await batchNativeFinancial(now, {
      buyerNodeId: '12'.repeat(32),
      sellerNodeId: '34'.repeat(32),
    });
    await rig.seller().open(await rig.buyer.open());
    const close = await rig.seller().close();
    await rig.buyer.reconcile(rig.observe);
    await rig.dispose();
    const local = sessionNativeRpc(rig.vm);
    let account: 'final' | 'open' | 'lost' = 'final';
    const held = withOpenAccount(local.rpc, close.channelId);
    const rpc = withRpc(local.rpc, {
      getAccountInfo: (
        ...args: Parameters<typeof local.rpc.getAccountInfo>
      ) => ({
        send: async () => {
          if (account === 'lost')
            throw new Error('Synthetic account read lost');
          return (account === 'open' ? held : local.rpc)
            .getAccountInfo(...args)
            .send();
        },
      }),
    });
    const terms = { ...rig.terms, expiresAt: rig.terms.expiresAt + 10000 };
    const next = await createBatchBuyer({
      ...rig.buyerOptions,
      terms,
      paths: batchSessionPathsIn(
        { GYBLOS_HOME: join(rig.root, 'next') },
        ROLE_DIRECTORIES.buyer,
      ),
    });
    t.after(next.dispose);
    const payload = await next.open();
    const paths = batchSessionPathsIn({ GYBLOS_HOME: rig.root }, side);
    const options = { paths, rpcUrl: OFFLINE_RPC_URL, rpc, now };
    const env = { GYBLOS_HOME: rig.root };
    const openBuyer = () =>
      openBatchBuyerPool({
        paths: batchPoolPathsIn(env),
        now,
        backend: async (child) => {
          return openBatchBuyerBackend({
            ...options,
            paths: child,
            payer: rig.vm.payer,
          });
        },
      });
    const buyer = await openBuyer();
    t.after(() => buyer.dispose());
    assert.equal(await buyer.resolve(terms.sellerNodeId), true);
    const openSeller = () =>
      openBatchSellerRegistry({
        ...options,
        paths: batchSellerPathsIn(env),
        maxSessions: 2,
        feePayer: rig.vm.feePayer,
        authorizer: rig.vm.authorizer,
        signer: rig.vm.signer,
      });
    const seller = await openSeller();
    t.after(() => seller.dispose());
    const renew = async () => {
      await rm(paths.scan, { force: true });
      if (side === ROLE_DIRECTORIES.buyer)
        return buyer.renew(terms.sellerNodeId, close.channelId, terms, false);
      return seller.backend(terms.buyerNodeId).renew!(
        close.channelId,
        terms,
        payload,
      );
    };
    const sends = rig.vm.sends();
    for (const [state, code] of [
      ['lost', SESSION_CODES.UNAVAILABLE],
      ['open', SESSION_CODES.UNVERIFIED],
    ] as const) {
      account = state;
      await assert.rejects(renew(), { code });
      assert.equal(
        (await inspectBatchSession(paths))?.snapshot.channelId,
        close.channelId,
      );
    }
    account = 'final';
    local.failReceipts(true);
    await renew();
    assert.notEqual(
      (await inspectBatchSession(paths))?.snapshot.channelId,
      close.channelId,
    );
    assert.equal(rig.vm.sends(), sends);
  });
}
