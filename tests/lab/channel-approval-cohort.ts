import assert from 'node:assert/strict';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import {
  createBatchBuyer,
  createBatchSeller,
  finalizedRequestCharge,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  SESSION_STATES,
  type SessionRequest,
} from '@gyblos/protocol/payment-session';

import { batchLoopback } from '../support/batch-loopback';
import { batchNativeFinancial } from '../support/batch-native';
import { blockIntent } from '../support/session-block-intent';
import { validatorChannel } from './channel-validator';

const width = 500;
const full = 204;
const funds = 2000000n;
const timeout = 900000;
const peer = '12'.repeat(32);
const sellerNodeId = '34'.repeat(32);
async function liteSvmChannel(t: TestContext, cleanup: AsyncDisposableStack) {
  t.mock.method(Date, 'now', () => 1800000000000);
  const home = cleanup.use(
    await mkdtempDisposable(join(tmpdir(), 'gyb-approval-cohort-')),
  );
  const f = await batchNativeFinancial(
    Date.now,
    { buyerNodeId: peer, sellerNodeId },
    {
      home: home.path,
      maxInFlight: width,
      depositAtomic: '1000000',
      signers: { funds },
    },
  );
  cleanup.defer(f.dispose);
  await f.seller().open(await f.buyer.open(undefined, true));
  return f;
}

function request(index: number): SessionRequest {
  const id = index.toString(16);
  return {
    requestId: id.padStart(32, '0'),
    requestDigest: id.padStart(64, '0'),
    maxAtomic: '1200',
  };
}
function checkpoint(
  row: SessionRequest,
  base: number,
  terminal: boolean,
  index = 0,
) {
  return {
    ...blockIntent(
      row,
      index,
      terminal ? '1016' : '1008',
      terminal,
      String(base),
    ),
    usage: { inputTokens: 31, outputTokens: terminal ? 96 : 95 },
  };
}

for (const backend of ['solana-test-validator', 'LiteSVM'] as const)
  void test(
    'H66 one synthetic 500-wide window accounts for every request after an unaccepted terminal token on ' +
      backend,
    { timeout },
    async (t) => {
      const cleanup = new AsyncDisposableStack();
      t.after(() => cleanup.disposeAsync());
      const f =
        backend === 'solana-test-validator'
          ? await validatorChannel(t, peer, sellerNodeId, true, width, {
              timeoutMs: timeout,
            })
          : await liteSvmChannel(t, cleanup);
      const { buyer, terms } = f;
      const { now } = f.buyerOptions;
      const balance = () =>
        'vm' in f ? f.vm.balance(f.vm.payer.address) : f.balance(terms.buyer);
      const seller = f.seller();
      const reserve = async (row: SessionRequest) => {
        const local = await buyer.beginBlocks(row, row.requestDigest);
        const remote = await seller.reserveBlocks(row, peer);
        assert.ok(local.fresh && remote.fresh);
      };
      const approve = async (row: SessionRequest, terminal: boolean) => {
        t.signal.throwIfAborted();
        const intent = checkpoint(
          row,
          Number(buyer.snapshot().cumulativeAtomic),
          terminal,
        );
        await seller.checkpoint(intent);
        const voucher = await buyer.approveBlock(
          intent,
          intent.bill.chargedAtomic,
        );
        await seller.acceptBlock(intent, voucher, peer);
        await buyer.acknowledgeBlock(intent);
        return intent;
      };
      const { channelId } = buyer.snapshot();
      assert.ok(channelId);
      assert.equal(await balance(), funds - BigInt(terms.depositAtomic));
      const warmup = request(0);
      await reserve(warmup);
      await approve(warmup, true);
      const pending = request(width);
      const siblings = Array.from({ length: width - 1 }, (_, index) =>
        request(index + 1),
      );
      const grants = await Promise.allSettled(
        [...siblings, pending].map(reserve),
      );
      for (const result of grants)
        if (result.status === 'rejected') throw result.reason;
      for (const side of [buyer, seller]) {
        assert.equal(side.snapshot().reservedAtomic, '600000');
        assert.equal(side.snapshot().cumulativeAtomic, '1016');
      }
      const accepted = await approve(pending, false);
      assert.ok(buyer.stopAtPrefix);
      for (const [index, row] of siblings.entries()) {
        const prefix = await approve(row, index < full);
        if (!prefix.terminal) {
          await buyer.stopAtPrefix(prefix);
          await seller.releaseBlocks(row.requestId);
        }
      }
      assert.equal(buyer.acceptedBill?.(warmup.requestId), undefined);
      const base =
        Number(buyer.snapshot().cumulativeAtomic) -
        Number(accepted.bill.chargedAtomic);
      const last = checkpoint(pending, base, true, 1);
      await seller.checkpoint(last);
      const signed = await buyer.approveBlock(last, last.bill.chargedAtomic);
      const interrupted = (client: typeof buyer, provider: typeof seller) => {
        const local = client.snapshot();
        const remote = provider.snapshot();
        assert.equal(local.channelId, channelId);
        assert.equal(remote.channelId, channelId);
        assert.equal(local.cumulativeAtomic, '506656');
        assert.equal(remote.cumulativeAtomic, '506648');
        assert.equal(local.reservedAtomic, '184');
        assert.equal(remote.reservedAtomic, '192');
        assert.equal(
          client.pendingBlockRequest()?.requestId,
          pending.requestId,
        );
      };
      interrupted(buyer, seller);
      await buyer.dispose();
      await seller.dispose();
      const reopened = await createBatchBuyer(f.buyerOptions);
      cleanup.defer(() => reopened.dispose());
      const host = await createBatchSeller(f.sellerOptions);
      cleanup.defer(() => host.dispose());
      interrupted(reopened, host);
      const proof = await reopened.recoverBlockApproval();
      assert.ok(
        proof?.intent.terminal && proof.voucher.signature === signed.signature,
      );
      const replay = t.mock.method(host, 'resumeBlock');
      const service = createSellerBatchSession({
        session: host,
        terms,
        now,
        offers: () => assert.fail('No inference during reconciliation'),
      });
      const wire = await batchLoopback(service, terms, true);
      cleanup.defer(() => wire.close());
      let hidden = 0;
      const session = createBuyerBatchSession({
        ...wire,
        terms,
        now,
        buyer: reopened,
        meterFor: () => assert.fail('No recount during reconciliation'),
        unresolved: async () => false,
        verify: async () => {},
        observe: f.observe,
        onUndelivered: () => {
          hidden++;
        },
      });
      cleanup.defer(async () => {
        await session.disconnect();
        await session.settled();
      });
      assert.equal(await session.recoverApproval(), true);
      assert.equal(hidden, 1);
      assert.equal(replay.mock.callCount(), 0);
      for (const side of [reopened, host]) {
        const snapshot = side.snapshot();
        assert.equal(snapshot.channelId, channelId);
        assert.equal(snapshot.state, SESSION_STATES.CLOSED);
        assert.equal(snapshot.reservedAtomic, '0');
      }
      const settled = await reopened.reconcile(f.observe);
      assert.ok(settled);
      assert.equal(settled.chargedAtomic, '506648');
      assert.equal(settled.refundedAtomic, '493352');
      assert.equal(await balance(), funds - 506648n);
      for (const paths of [f.buyerOptions.paths, f.sellerOptions.paths]) {
        const stored = await inspectBatchSession(paths);
        assert.equal(stored?.archivedProof, true);
        assert.equal(stored?.recoverable, false);
        assert.equal(stored?.pending, false);
        if (paths === f.buyerOptions.paths)
          assert.deepEqual(stored.interruptedQuestions, [
            pending.requestDigest,
          ]);
      }
      const policy = {
        version: BUYER_API.VERSION,
        policyId: '1'.repeat(32),
        model: 'synthetic',
        maxTokens: 96,
        maxAtomic: '1200',
        network: terms.network,
        mint: terms.mint,
        payer: terms.buyer,
      };
      const reviewStarted = performance.now();
      let attributed = 0n;
      const requests = [warmup, ...siblings, pending];
      for (const [index, row] of requests.entries()) {
        t.signal.throwIfAborted();
        const review = await finalizedRequestCharge(
          f.buyerOptions.paths,
          backend === 'solana-test-validator'
            ? 'http://127.0.0.1:18859'
            : 'http://127.0.0.1:9',
          {
            channelId,
            sellerNodeId: terms.sellerNodeId,
            requestId: row.requestId,
            baseAtomic: index === 0 ? '0' : '1016',
          },
          policy,
        );
        assert.ok(review, 'Missing attribution for index ' + String(index));
        assert.ok(review.transaction === settled.transaction);
        assert.equal(review.chargeAtomic, index <= full ? '1016' : '1008');
        attributed += BigInt(review.chargeAtomic);
      }
      const reviewMs = Math.round(performance.now() - reviewStarted);
      assert.equal(attributed, BigInt(settled.chargedAtomic));
      assert.equal(reopened.pendingBlockRequest(), undefined);
      assert.equal(await session.recoverApproval(), false);
      assert.equal(replay.mock.callCount(), 0);
      assert.equal(await balance(), funds - attributed);
      t.diagnostic(
        JSON.stringify({
          backend,
          requests: requests.length,
          full: full + 1,
          prefixes: width - full,
          charged: settled.chargedAtomic,
          refund: settled.refundedAtomic,
          reviewMs,
        }),
      );
    },
  );
