import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import {
  createBatchBuyer,
  createBatchSeller,
  finalizedRequestCharge,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';

import { batchDeferred } from '../support/batch-deferred';
import { endpoint, within } from '../support/native-fixture';
import { until } from '../support/rpc-route';
import { launch, modelId } from './channel-qwen-engine';
import { qwenChannel } from './channel-qwen-session';

const width = 500;
const timeout = 180000;
const input = {
  messages: [
    {
      role: FREE_CHAT_ROLES.USER,
      content:
        'Write the word blue 200 times separated by single spaces. No introduction or punctuation.',
    },
  ],
  maxTokens: 96,
};
async function setup(t: TestContext, ollama: boolean) {
  const identities = {
    caller: [...randomBytes(32)],
    seller: [...randomBytes(32)],
  };
  const engine = await launch(t, ollama, { slots: 4, timeoutMs: timeout });
  const channel = await qwenChannel(t, engine, width, {
    identities,
    requestsPerMinute: TRANSPORT_LIMITS.paidRequestsPerWindow,
  });
  assert.equal(channel.meter.chat(input.messages), 31);
  return { ...channel, identities, engine };
}

type Rig = Awaited<ReturnType<typeof setup>>;
async function restart(t: TestContext, rig: Rig) {
  const { identities, f, offers, meter, quote } = rig;
  const seller = await endpoint(identities.seller, [SESSION_BLOCKS.windowAlpn]);
  let stop = () => seller.close();
  t.after(() => stop());
  const caller = await endpoint(identities.caller, [SESSION_BLOCKS.windowAlpn]);
  t.after(() => caller.close());
  const local = await createBatchBuyer(f.buyerOptions);
  t.after(() => local.dispose());
  const remote = await createBatchSeller(f.sellerOptions);
  t.after(() => remote.dispose());
  const batchSessions = createSellerBatchSession({
    session: remote,
    terms: f.terms,
    offers: () => [offers.live],
    now: Date.now,
  });
  const server = serveSellerTransport(
    seller,
    { free: undefined, batchSessions },
    {
      relayOnly: false,
      limits: {
        transport: TRANSPORT_LIMITS,
        maxConcurrentRequests: width,
        maxFreeBuyers: 1,
      },
    },
  );
  stop = () => server.close();
  let hidden = 0;
  const buyer = createBuyerBatchSession({
    endpoint: caller,
    destination: seller.addr(),
    terms: f.terms,
    buyer: local,
    meter,
    now: Date.now,
    unresolved: async () => false,
    verify: async () => {},
    observe: f.observe,
    openingQuote: await quote(0, 8),
    onUndelivered: () => {
      hidden++;
    },
  });
  t.after(async () => {
    await buyer.disconnect();
    await buyer.settled();
  });
  return { local, remote, buyer, hidden: () => hidden };
}

for (const ollama of [false, true]) {
  const name = ollama ? 'Ollama' : 'llama.cpp';
  for (const cutAt of ['hidden terminal', 'signed prefix', 'lost ACK'] as const)
    void test(
      'H66 ' + cutAt + ' after both peers restart on ' + name,
      { timeout },
      async (t) => {
        const hidden = cutAt === 'hidden terminal';
        const prefix = cutAt === 'signed prefix';
        const rig = await setup(t, ollama);
        const { buyer, f, offers, quote } = rig;
        const channelId = f.buyer.snapshot().channelId;
        assert.ok(channelId);
        const remote = f.seller();
        const count = hidden ? 20 : 2;
        const siblings = await Promise.all(
          Array.from({ length: count }, (_, i) =>
            quote(i + 1, input.maxTokens),
          ),
        );
        const resume = batchDeferred<void>();
        offers.generate(async (args) => {
          await resume.promise;
          return rig.engine.generate(args);
        });
        const cohort = Promise.allSettled(
          siblings.map((q) => buyer.execute(q, input)),
        );
        try {
          await until(() => offers.generations() === count, 15000);
          for (const side of [f.buyer, remote])
            assert.equal(side.snapshot().reservedAtomic, String(count * 1200));
        } finally {
          resume.resolve();
          await cohort;
        }
        for (const result of await cohort)
          assert.equal(result.status, 'fulfilled');
        for (const q of siblings)
          assert.equal(
            f.buyer.acceptedBill?.(q.offer.requestId)?.chargedAtomic,
            '1016',
          );
        const base = count * 1016;
        const last = await quote(count + 1, input.maxTokens);
        const accept = remote.acceptBlock.bind(remote);
        let signed: string | undefined;
        const cut = t.mock.method(
          remote,
          'acceptBlock',
          async (...args: Parameters<typeof accept>) => {
            const [intent, voucher] = args;
            if (
              prefix
                ? intent.terminal || intent.usage.outputTokens !== 95
                : !intent.terminal
            )
              return accept(...args);
            signed = voucher.signature;
            if (cutAt === 'lost ACK') await accept(...args);
            throw new Error('Interrupted approval');
          },
        );
        await assert.rejects(buyer.execute(last, input));
        await buyer.disconnect();
        await buyer.settled();
        await rig.closeTransport();
        cut.mock.restore();
        assert.ok(signed);
        assert.equal(offers.generations(), count + 1);
        const checkCut = (local: typeof f.buyer, peer: typeof remote) => {
          assert.equal(local.snapshot().channelId, channelId);
          assert.equal(peer.snapshot().channelId, channelId);
          assert.equal(
            local.snapshot().cumulativeAtomic,
            String(base + (prefix ? 1008 : 1016)),
          );
          if (hidden) {
            assert.equal(peer.snapshot().cumulativeAtomic, String(base + 1008));
            assert.equal(local.snapshot().reservedAtomic, '184');
            assert.equal(peer.snapshot().reservedAtomic, '192');
          } else if (prefix) {
            assert.equal(peer.snapshot().cumulativeAtomic, String(base + 760));
            assert.equal(local.snapshot().reservedAtomic, '192');
            assert.equal(peer.snapshot().reservedAtomic, '440');
          } else {
            assert.equal(peer.snapshot().cumulativeAtomic, String(base + 1016));
            assert.equal(local.snapshot().reservedAtomic, '184');
            assert.equal(peer.snapshot().reservedAtomic, '0');
          }
          assert.equal(
            local.pendingBlockRequest()?.requestId,
            last.offer.requestId,
          );
        };
        checkCut(f.buyer, remote);
        await f.buyer.dispose();
        await remote.dispose();
        if (hidden) {
          const journals = await Promise.all(
            [f.buyerOptions.paths, f.sellerOptions.paths].map(async (paths) => {
              const bytes = await readFile(paths.state);
              const envelope: unknown = JSON.parse(bytes.toString('utf8'));
              assert.ok(envelope && typeof envelope === 'object');
              const compressed =
                'codec' in envelope && typeof envelope.codec === 'string';
              assert.ok(compressed || bytes.length > 16 * 1024);
              return { bytes: bytes.length, compressed };
            }),
          );
          t.diagnostic('Journals before restart ' + JSON.stringify(journals));
        }
        const recovered = await restart(t, rig);
        const { local, remote: peer } = recovered;
        checkCut(local, peer);
        const proof = await local.recoverBlockApproval();
        assert.ok(
          proof &&
            proof.intent.terminal === !prefix &&
            proof.voucher.signature === signed,
        );
        const original = peer.resumeBlock.bind(peer);
        const replay = t.mock.method(
          peer,
          'resumeBlock',
          async (...args: Parameters<typeof original>) => {
            assert.ok(args[0].voucher.signature === signed);
            return original(...args);
          },
        );
        assert.equal(await recovered.buyer.recoverApproval(), true);
        assert.equal(recovered.hidden(), prefix ? 0 : 1);
        assert.equal(replay.mock.callCount(), hidden ? 0 : 1);
        assert.equal(offers.generations(), count + 1);
        const charge = hidden || prefix ? 1008 : 1016;
        const total = base + charge;
        assert.ok(local.pendingBlockRequest() === undefined);
        assert.equal(await recovered.buyer.recoverApproval(), false);
        if (!hidden) {
          for (const side of [local, peer]) {
            assert.equal(side.snapshot().state, SESSION_STATES.OPEN);
            assert.equal(side.snapshot().cumulativeAtomic, String(total));
            assert.equal(side.snapshot().reservedAtomic, '0');
          }
          await recovered.buyer.disconnect();
          await recovered.buyer.settled();
          await peer.close();
          await local.reconcile(f.observe);
        }
        for (const side of [local, peer]) {
          assert.equal(side.snapshot().channelId, channelId);
          assert.equal(side.snapshot().state, SESSION_STATES.CLOSED);
          assert.equal(side.snapshot().reservedAtomic, '0');
        }
        const settled = await local.reconcile(f.observe);
        assert.ok(settled);
        assert.equal(settled.chargedAtomic, String(total));
        assert.equal(settled.refundedAtomic, String(1000000 - total));
        assert.equal(await f.balance(f.terms.buyer), BigInt(2000000 - total));
        for (const request of [...siblings, last]) {
          const reviewed = await finalizedRequestCharge(
            f.buyerOptions.paths,
            'http://127.0.0.1:18859',
            {
              channelId,
              requestId: request.offer.requestId,
              sellerNodeId: f.terms.sellerNodeId,
              baseAtomic: request === last ? String(base) : '0',
            },
            {
              version: BUYER_API.VERSION,
              policyId: 'test',
              model: modelId,
              maxTokens: input.maxTokens,
              maxAtomic: request.offer.maxAtomic,
              network: f.terms.network,
              mint: f.terms.mint,
              payer: f.terms.buyer,
            },
          );
          assert.ok(reviewed);
          assert.equal(
            reviewed.chargeAtomic,
            request === last ? String(charge) : '1016',
          );
          assert.ok(reviewed.transaction === settled.transaction);
        }
        assert.equal(replay.mock.callCount(), hidden ? 0 : 1);
        assert.equal(offers.generations(), count + 1);
        t.diagnostic(
          JSON.stringify({
            count,
            total,
            refund: settled.refundedAtomic,
            replay: replay.mock.callCount(),
          }),
        );
      },
    );

  void test(
    'H60 pre-send cancellation releases only its own hold during native generation on ' +
      name,
    { timeout },
    async (t) => {
      const { f, offers, engine, buyer, quote } = await setup(t, ollama);
      const first = await quote(1, input.maxTokens);
      const second = await quote(2, input.maxTokens);
      const started = batchDeferred<void>();
      const resume = batchDeferred<void>();
      offers.generate(async (args) => {
        started.resolve();
        await resume.promise;
        return engine.generate(args);
      });
      const completed = buyer.execute(first, input);
      try {
        await within(started.promise, 15000);
        const stop = new AbortController();
        const begin = f.buyer.beginBlocks.bind(f.buyer);
        const cancel = t.mock.method(
          f.buyer,
          'beginBlocks',
          async (...args: Parameters<typeof begin>) => {
            const grant = await begin(...args);
            stop.abort();
            return grant;
          },
        );
        await assert.rejects(buyer.execute(second, input, stop.signal));
        assert.equal(cancel.mock.callCount(), 1);
        assert.ok(stop.signal.aborted);
        await until(
          () => f.buyer.snapshot().reservedAtomic === first.offer.maxAtomic,
        );
        assert.equal(
          f.seller().snapshot().reservedAtomic,
          first.offer.maxAtomic,
        );
        assert.equal(offers.generations(), 1);
      } finally {
        resume.resolve();
        await Promise.allSettled([completed]);
      }
      await completed;
      assert.equal(offers.generations(), 1);
      assert.equal(
        f.buyer.acceptedBill?.(first.offer.requestId)?.chargedAtomic,
        '1016',
      );
      assert.equal(f.buyer.acceptedBill?.(second.offer.requestId), undefined);
      for (const side of [f.buyer, f.seller()]) {
        assert.equal(side.snapshot().reservedAtomic, '0');
        assert.equal(side.snapshot().cumulativeAtomic, '1016');
      }
      await buyer.disconnect();
      await buyer.settled();
      const close = await f.seller().close();
      assert.equal(close.chargedAtomic, '1016');
      assert.equal(close.refundedAtomic, '998984');
      assert.equal((await f.buyer.reconcile(f.observe))?.chargedAtomic, '1016');
      assert.equal(await f.balance(f.terms.buyer), 1998984n);
    },
  );
}
