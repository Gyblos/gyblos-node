import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { test } from 'node:test';

import { recoverBatchBuyer } from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from './support/batch-native';
import { sessionNativeRpc } from './support/session-native-rpc';

for (const cut of [true, false])
  void test(`F02 a restored closing buyer rejects old grouped releases (control read interrupted: ${cut})`, async (t) => {
    const now = () => 1_800_000_000_000;
    t.mock.method(Date, 'now', now);
    await using cleanup = new AsyncDisposableStack();
    const f = await batchNativeFinancial(
      now,
      {
        buyerNodeId: '12'.repeat(32),
        sellerNodeId: '34'.repeat(32),
      },
      { maxInFlight: 2 },
    );
    cleanup.defer(() => rm(f.root, { recursive: true, force: true }));
    cleanup.defer(f.dispose);
    const seller = f.seller();
    await seller.open(await f.buyer.open(undefined, true));
    const requests = ['11', '22'].map((hex) => ({
      requestId: hex.repeat(16),
      requestDigest: hex.repeat(32),
      maxAtomic: '200',
    }));
    for (const request of requests) {
      await f.buyer.beginBlocks(request);
      await seller.reserveBlocks(request, f.terms.buyerNodeId);
      assert.equal(await seller.releaseUnbilled?.(request.requestId), true);
    }
    const proofs = requests.map((request) => {
      const releasedDigest = seller.absentRequest?.(
        request.requestId,
      )?.releasedDigest;
      assert.ok(releasedDigest);
      return {
        request,
        snapshot: seller.snapshot(),
        absentRequestId: request.requestId,
        releasedDigest,
      };
    });
    assert.equal(seller.snapshot().reservedAtomic, '0');
    await f.dispose();
    const { paths } = f.buyerOptions;
    const local = sessionNativeRpc(f.vm);
    local.loseBlockhash(cut);
    const closing = recoverBatchBuyer({
      paths,
      payer: f.vm.payer,
      rpcUrl: 'http://127.0.0.1:9',
      rpc: local.rpc,
      byOwner: true,
      now,
      sleep: async () => {},
    });
    if (cut) await assert.rejects(closing, { code: SESSION_CODES.UNAVAILABLE });
    else assert.equal((await closing)?.step, 'close-requested');
    await f.restartBuyer();
    const before = f.buyer.snapshot();
    assert.equal(before.state, SESSION_STATES.CLOSING);
    assert.equal(before.reservedAtomic, '400');
    const bytes = await readFile(paths.state);
    const release = f.buyer.releaseDeclinedTogether;
    assert.ok(release);
    await assert.rejects(release(proofs), { code: SESSION_CODES.UNVERIFIED });
    assert.deepEqual(f.buyer.snapshot(), before);
    assert.ok(bytes.equals(await readFile(paths.state)));
    await f.restartBuyer();
    assert.deepEqual(f.buyer.snapshot(), before);
  });
