import assert from 'node:assert/strict';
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
import { sessionNativeRpc } from '../support/session-native-rpc';
import { OFFLINE_RPC_URL, withRpc } from '../support/unsent-opening';
import { signatureOf } from '../support/upto-chain-history';

for (const side of Object.values(ROLE_DIRECTORIES)) {
  void test(`${side} renewal locates the prior opening faster but verifies it again before rotating`, async (t) => {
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
    const extra = signatureOf(58);
    let funded = false;
    const later = signatureOf(59);
    let probes = 0;
    let originals = 0;
    const rpc = withRpc(local.rpc, {
      getSignaturesForAddress: (
        ...args: Parameters<typeof local.rpc.getSignaturesForAddress>
      ) => ({
        send: async () => [
          ...(funded ? [{ signature: later, err: null }] : []),
          ...(await local.rpc.getSignaturesForAddress(...args).send()),
          { signature: extra, err: null },
        ],
      }),
      getTransaction: (...args: Parameters<typeof local.getTransaction>) => ({
        send: async () => {
          if (args[0] === later) {
            return {
              meta: {
                err: null,
                preTokenBalances: [],
                postTokenBalances: [
                  {
                    owner: close.channelId,
                    mint: rig.terms.mint,
                    uiTokenAmount: { amount: '25' },
                  },
                ],
              },
              transaction: {
                signatures: [later],
                message: { accountKeys: [close.channelId] },
              },
            };
          }
          if (args[0] === extra) {
            if (args[1].encoding === 'base64') {
              probes++;
              return null;
            }
            return {
              meta: { err: null, preTokenBalances: [], postTokenBalances: [] },
              transaction: {
                signatures: [extra],
                message: { accountKeys: [close.channelId] },
              },
            };
          }
          if (args[1].encoding === 'base64') originals++;
          return local.getTransaction(...args).send();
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
    let creations = 0;
    const env = { GYBLOS_HOME: rig.root };
    const openBuyer = () =>
      openBatchBuyerPool({
        paths: batchPoolPathsIn(env),
        now,
        backend: async (child) => {
          creations++;
          return openBatchBuyerBackend({
            ...options,
            paths: child,
            payer: rig.vm.payer,
          });
        },
      });
    let buyer = await openBuyer();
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
    let seller = await openSeller();
    t.after(() => seller.dispose());
    const renew = () => {
      if (side === ROLE_DIRECTORIES.buyer)
        return buyer.renew(terms.sellerNodeId, close.channelId, terms, false);
      creations++;
      return seller.backend(terms.buyerNodeId).renew!(
        close.channelId,
        terms,
        payload,
      );
    };
    const sends = rig.vm.sends();
    local.failReceipts(true);
    await assert.rejects(renew());
    assert.equal(probes, 1);
    assert.equal(originals, 1);
    await assert.rejects(renew());
    assert.equal(creations, 2);
    assert.equal(probes, 1);
    assert.equal(originals, 2);
    if (side === ROLE_DIRECTORIES.buyer) {
      options.rpc = withRpc(rpc, {});
      await assert.rejects(renew());
      assert.equal(probes, 2);
      await buyer.dispose();
      buyer = await openBuyer();
    } else {
      await seller.dispose();
      seller = await openSeller();
    }
    const previousProbes = probes;
    await assert.rejects(renew());
    assert.equal(probes, previousProbes + 1);
    local.failReceipts(false);
    local.hideOriginal(true);
    await assert.rejects(renew(), { code: SESSION_CODES.UNVERIFIED });
    assert.equal(
      (await inspectBatchSession(paths))?.snapshot.channelId,
      close.channelId,
    );
    local.hideOriginal(false);
    funded = true;
    await assert.rejects(renew(), { code: SESSION_CODES.UNVERIFIED });
    assert.equal(
      (await inspectBatchSession(paths))?.snapshot.channelId,
      close.channelId,
    );
    funded = false;
    await renew();
    assert.notEqual(
      (await inspectBatchSession(paths))?.snapshot.channelId,
      close.channelId,
    );
    assert.equal(rig.vm.sends(), sends);
  });
}
