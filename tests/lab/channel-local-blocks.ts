import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { recountedMeter } from '@gyblos/node/free-meter';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import {
  createBatchBuyer,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCKS,
  type SessionBlockIntent,
} from '@gyblos/protocol/session-blocks';

import {
  blockTestMeter,
  configureBlockEngine,
} from '../support/batch-block-product';
import { batchDeferred } from '../support/batch-deferred';
import { batchOfferFixture } from '../support/batch-iroh-offer';
import { endpoint, within } from '../support/native-fixture';
import { until } from '../support/rpc-route';
import { localEngine, localVllm } from './channel-engines';
import {
  validatorDistribution,
  verifyStreamCharges,
} from './channel-settlement';
import { validatorChannel } from './channel-validator';

for (const incremental of [false, true]) {
  void test(
    'C01 F02 R02 ' +
      (incremental ? 'incremental' : 'final-only') +
      ' on one channel with three native streams, cancellation and lost ACK recovery after buyer restart',
    { timeout: 160000 },
    async (t) => {
      const seller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
      const caller = await endpoint(undefined, [SESSION_BLOCKS.windowAlpn]);
      const f = await validatorChannel(
        t,
        caller.id().toString(),
        seller.id().toString(),
        true,
        500,
      );
      const { balances, distribute } = await validatorDistribution(
        t,
        f,
        incremental,
      );
      const engines = await Promise.all([
        localEngine(t, true),
        process.env.GYBLOS_LAB_VLLM === '1'
          ? localVllm()
          : localEngine(t, false),
        localEngine(t, false, true),
      ]);
      const offers = await batchOfferFixture(f.terms, f.owner, Date.now);
      const unitPrice = 10000n;
      const pricePerMillion = String(unitPrice * 1000000n);
      offers.base.prices = {
        inputAtomicPerMtok: pricePerMillion,
        outputAtomicPerMtok: pricePerMillion,
      };
      configureBlockEngine(offers);
      const ready = offers.live.readiness();
      offers.live.readiness = () => ready;
      const meter = {
        ...blockTestMeter,
        count: (text: string) => text.match(/[^ ]+/g)?.length ?? 0,
        stablePrefix(text: string, target = Number.MAX_SAFE_INTEGER) {
          let tokens = 0;
          let characters = 0;
          for (const part of text.matchAll(/[^ ]+ /g)) {
            characters = part.index + part[0].length - 1;
            tokens++;
            if (tokens >= target) break;
          }
          return { tokens, characters };
        },
      };
      offers.live.meter = recountedMeter(meter);
      const paused = batchDeferred<void>();
      const resume = batchDeferred<void>();
      let engineFinished = false;
      let dispatched = 0;
      offers.generate(async (input) => {
        const index = dispatched++;
        const engine = engines[index % engines.length]!;
        t.diagnostic('Engine entered ' + index);

        const answer = await engine.generate({
          prompt:
            'Repeat these words exactly: red green blue orange yellow purple white black.',
          maxTokens: 16,
          signal: input.signal,
          onText: async (text) => {
            if (index === 0) {
              paused.resolve();
              await resume.promise;
            }
            await input.onText?.(text);
          },
        });
        t.diagnostic('Engine returned ' + index);
        if (index === 0) engineFinished = true;
        return {
          ...answer,
          usage: {
            ...answer.usage,
            inputTokens: 2,
            outputTokens: meter.count(answer.text),
          },
        };
      });
      const input = { ...offers.input, maxTokens: 30 };
      const quote = (id: number) =>
        offers.quote(id, {
          blockWindow: 500,
          maxTokens: input.maxTokens,
          maxAtomic: '320000',
        });
      const host = await startSellerSessionHost({
        registry: {
          list: async () => [],
          permits: async (peer) => peer === f.terms.buyerNodeId,
          backend: () => ({
            inspect: () => inspectBatchSession(f.paths),
            create: async () => f.seller(),
          }),
          async dispose() {},
        },
        description: f.terms,
        owner: f.terms.owner,
        nodeId: f.terms.sellerNodeId,
        maxOperations: 3,
        blockWindow: 500,
        offers: () => [offers.live],
        now: Date.now,
        blockTargetTokens: 2,
      });
      const service = host.service;
      const server = serveSellerTransport(
        seller,
        { free: undefined, batchSessions: service },
        {
          relayOnly: false,
          limits: {
            transport: { ...TRANSPORT_LIMITS, maxConcurrent: 3 },
            maxFreeBuyers: 1,
            maxConcurrentRequests: 3,
          },
        },
      );
      const openingQuote = await quote(0);
      const connect = (buyer: typeof f.buyer) =>
        createBuyerBatchSession({
          endpoint: caller,
          destination: seller.addr(),
          terms: f.terms,
          buyer,
          meter,
          now: Date.now,
          unresolved: async () => false,
          verify: async () => {},
          observe: f.observe,
          openingQuote,
        });
      const buyer = connect(f.buyer);
      t.after(async () => {
        await buyer.disconnect();
        await buyer.settled();
        await caller.close();
        await server.close();
        await host.close();
      });

      const channel = f.buyer.snapshot().channelId;
      const remote = f.seller();
      const accept = remote.acceptBlock.bind(remote);
      const lost = new AbortController();
      let dropAck = false;
      const checkpoints: SessionBlockIntent[] = [];
      let latest: SessionVoucher | undefined;
      let cutAt = 0;
      const elapsed = (start: number) => Math.round(performance.now() - start);
      const start = performance.now();
      const cut = t.mock.method(
        remote,
        'acceptBlock',
        async (...args: Parameters<typeof accept>) => {
          await accept(...args);
          checkpoints.push(args[0]);
          latest = args[1];
          if (dropAck) {
            cutAt = performance.now();
            lost.abort();
          }
        },
      );
      const checkPayout = async (amount: bigint) => {
        assert.ok(latest && BigInt(latest.maxClaimableAmount) === amount);
        await distribute(latest);
        assert.equal(await f.balance(f.terms.buyer), 1000000n);
      };
      const a = await quote(1);
      let siblings = 0n;
      const first = buyer.execute(a, input, t.signal);
      const controller = new AbortController();
      const prefix = batchDeferred<void>();
      const finish = batchDeferred<void>();
      try {
        await within(
          Promise.race([
            paused.promise,
            first.then(() => assert.fail('A completed early')),
          ]),
          30000,
        );
        const c = await quote(3);
        const third = buyer.execute(c, input, controller.signal, async () => {
          prefix.resolve();
          await finish.promise;
        });
        const rejected = third.then(
          () => false,
          () => controller.signal.aborted,
        );
        try {
          await within(
            Promise.race([
              prefix.promise,
              third.then(() => assert.fail('C completed early')),
            ]),
            30000,
          );
          const b = await quote(2);
          const second = await within(buyer.execute(b, input, t.signal), 30000);
          assert.ok(second.text.length > 0);
          t.diagnostic('B completed while A is paused at ms ' + elapsed(start));
          const completed = f.buyer.acceptedBill?.(b.offer.requestId);
          assert.ok(completed);
          assert.equal(f.buyer.acceptedBill?.(a.offer.requestId), undefined);
          controller.abort();
          finish.resolve();
          assert.ok(await within(rejected, 10000));
          const bill = f.buyer.acceptedBill?.(c.offer.requestId);
          assert.ok(bill && BigInt(bill.chargedAtomic) > 0n);
          siblings =
            BigInt(completed.chargedAtomic) + BigInt(bill.chargedAtomic);
          await until(
            () => f.seller().snapshot().reservedAtomic === a.offer.maxAtomic,
          );
          assert.equal(f.buyer.snapshot().reservedAtomic, a.offer.maxAtomic);
          assert.equal(f.buyer.snapshot().channelId, channel);
          await checkPayout(siblings);
          assert.equal(engineFinished, false);
          t.diagnostic(
            'B acknowledged and C stopped at a signed prefix while A retains its reservation',
          );
        } finally {
          controller.abort();
          finish.resolve();
          await rejected;
        }
      } finally {
        resume.resolve();
        await Promise.allSettled([first]);
      }
      assert.ok((await first).text.length > 0);
      assert.equal(dispatched, 3);
      assert.equal(f.buyer.snapshot().channelId, channel);
      assert.equal(f.buyer.snapshot().reservedAtomic, '0');
      const total = f.buyer.snapshot().cumulativeAtomic;
      const last = f.buyer.acceptedBill?.(a.offer.requestId);
      assert.ok(last);
      assert.equal(BigInt(total), siblings + BigInt(last.chargedAtomic));
      assert.equal(f.seller().snapshot().cumulativeAtomic, total);
      await checkPayout(BigInt(total));
      const beforeLoss = cut.mock.callCount();
      const fourth = await quote(4);
      dropAck = true;
      await assert.rejects(buyer.execute(fourth, input, lost.signal));
      await buyer.settled();
      assert.equal(cut.mock.callCount(), beforeLoss + 1);
      assert.ok(cutAt > 0);
      cut.mock.restore();
      await until(() => remote.snapshot().reservedAtomic === '0');
      const signed = remote.snapshot().cumulativeAtomic;
      assert.ok(BigInt(signed) > BigInt(total));
      assert.equal(f.buyer.snapshot().cumulativeAtomic, signed);
      const accepted = latest?.signature;
      assert.ok(accepted);
      assert.equal(
        f.buyer.pendingBlockRequest()?.requestId,
        fourth.offer.requestId,
      );
      await buyer.disconnect();
      await buyer.settled();
      await f.buyer.dispose();
      const restartAt = performance.now();
      const reopened = await createBatchBuyer(f.buyerOptions);
      const recovered = connect(reopened);
      t.after(async () => {
        await recovered.disconnect();
        await recovered.settled();
        await reopened.dispose();
      });
      assert.equal(
        reopened.pendingBlockRequest()?.requestId,
        fourth.offer.requestId,
      );
      const restore = remote.resumeBlock.bind(remote);
      const unavailable = t.mock.method(remote, 'resumeBlock', async () => {
        throw new Error('Unavailable proof');
      });
      await assert.rejects(recovered.recoverApproval());
      assert.equal(unavailable.mock.callCount(), 1);
      await assert.rejects(
        reopened.beginBlocks({
          requestId: '05'.repeat(16),
          requestDigest: '05'.repeat(32),
          maxAtomic: '10000',
        }),
        { code: SESSION_CODES.BUSY },
      );
      assert.equal(dispatched, 4);
      unavailable.mock.restore();
      assert.equal(
        reopened.pendingBlockRequest()?.requestId,
        fourth.offer.requestId,
      );
      assert.equal(await f.balance(f.terms.buyer), 1000000n);
      const proofAt = performance.now();
      const replay = t.mock.method(
        remote,
        'resumeBlock',
        async (...args: Parameters<typeof restore>) => {
          assert.ok(accepted && args[0].voucher.signature === accepted);
          return restore(...args);
        },
      );
      assert.equal(await recovered.recoverApproval(), true);
      t.diagnostic(
        'Recovery ms from cut ' +
          elapsed(cutAt) +
          ' from restart ' +
          elapsed(restartAt) +
          ' from proof availability ' +
          elapsed(proofAt),
      );
      assert.equal(reopened.pendingBlockRequest(), undefined);
      assert.equal(replay.mock.callCount(), 1);
      assert.equal(dispatched, 4);
      for (const side of [remote, reopened]) {
        assert.equal(side.snapshot().channelId, channel);
        assert.equal(side.snapshot().cumulativeAtomic, signed);
        assert.equal(side.snapshot().reservedAtomic, '0');
      }
      t.diagnostic(
        'R02 recovered the original signed prefix without regeneration',
      );
      const cumulative = verifyStreamCharges(
        t,
        reopened,
        checkpoints,
        unitPrice,
        dispatched,
      );
      await checkPayout(cumulative);
      await recovered.disconnect();
      await recovered.settled();
      const close = await f.seller().close();
      assert.equal(close.chargedAtomic, signed);
      assert.ok(close.refundedAtomic !== null);
      assert.equal(BigInt(close.refundedAtomic) + BigInt(signed), 1000000n);
      assert.equal(
        (await reopened.reconcile(f.observe))?.chargedAtomic,
        signed,
      );
      await balances(cumulative);
      assert.equal(await f.balance(f.terms.buyer), 2000000n - cumulative);
      for (const side of [remote, reopened]) {
        assert.equal(side.snapshot().state, SESSION_STATES.CLOSED);
        assert.equal(side.snapshot().reservedAtomic, '0');
      }
      t.diagnostic(
        'Verified settlement ' + signed + ' returned ' + close.refundedAtomic,
      );
    },
  );
}
