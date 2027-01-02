import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import {
  generationDeadlineMs,
  TIMEOUTS,
  TRANSPORT_LIMITS,
} from '@gyblos/config';
import { SELLER_CHANNEL_DIAGNOSTICS as CHANNEL } from '@gyblos/node/constants';
import {
  createBatchBuyer,
  createBatchSeller,
} from '@gyblos/payments-upto/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { ENGINE_ERROR_CODES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { batchDeferred } from '../support/batch-deferred';
import { within } from '../support/test-deadline';
import { traceLaunch } from './channel-burst-proof';
import { benchmarkMessages, launch } from './channel-qwen-engine';
import { qwenChannel } from './channel-qwen-session';

const timeoutMs = 180000;
const input = { messages: benchmarkMessages, maxTokens: 16 };
const phases = [
  CHANNEL.modelPhase,
  CHANNEL.streamPhase,
  CHANNEL.writerPhase,
] as const;
const canary = 'PRIVATE-SYNTHETIC-FAILURE';

function check(seen: Map<string, DiagnosticRecord[]>, ids: string[]) {
  assert.equal(seen.size, phases.length);
  const attempts = new Set<string>();
  const rows = phases.map((phase, i) => {
    const records = seen.get(ids[i]!);
    assert.ok(records?.length);
    const primary = records[0]!;
    assert.equal(primary.phase, phase);
    assert.equal(primary.component, CHANNEL.component);
    assert.ok(
      primary.correlationId &&
        records.every((r) => r.correlationId === primary.correlationId),
    );
    attempts.add(primary.correlationId);
    const body = JSON.stringify(records);
    for (const secret of [
      ...ids,
      canary,
      input.messages[0]!.content,
      'blue blue',
    ])
      assert.ok(!body.includes(secret));
    return { phase, code: primary.code };
  });
  assert.equal(attempts.size, phases.length);
  return rows;
}

for (const ollama of [true, false]) {
  const name = ollama ? 'Ollama' : 'llama.cpp';
  void test(
    'H85 a blocked prefix outlives the adapter idle budget on ' + name,
    { timeout: timeoutMs },
    async (t) => {
      const engine = await launch(t, ollama, { slots: 4, timeoutMs });
      const { f, buyer, quote, meter, failures, refresh } = await qwenChannel(
        t,
        engine,
        500,
        {
          timeoutMs,
          requestsPerMinute: TRANSPORT_LIMITS.paidRequestsPerWindow,
          observeFailures: true,
        },
      );
      const seller = f.seller();
      const long = { ...input, maxTokens: 96 };
      const tokens = meter.chat(long.messages);
      const idle = generationDeadlineMs(
        TIMEOUTS.generation,
        long.maxTokens,
        tokens,
      );
      const first = await quote(1, long.maxTokens);
      const id = first.offer.requestId;
      const checkpoint = seller.checkpoint.bind(seller);
      let blocked = 0;
      seller.checkpoint = async (intent) => {
        if (intent.bill.requestId === id && intent.index === 0) {
          blocked++;
          await delay(idle + 1000, undefined, { signal: t.signal });
        }
        return checkpoint(intent);
      };
      await assert.rejects(buyer.execute(first, long, t.signal), {
        code: PAID_EXECUTION_CODES.ENGINE,
      });
      assert.equal(blocked, 1);
      const records = failures.get(id);
      assert.ok(
        records?.some(
          (row) =>
            row.phase === CHANNEL.modelPhase &&
            row.code === ENGINE_ERROR_CODES.TIMEOUT,
        ),
      );
      assert.equal(f.buyer.acceptedBill?.(id)?.chargedAtomic, '760');
      for (const side of [seller, f.buyer]) {
        assert.equal(side.snapshot().cumulativeAtomic, '760');
        assert.equal(side.snapshot().reservedAtomic, '0');
      }
      refresh();
      const healthy = await buyer.execute(
        await quote(2, input.maxTokens),
        input,
        t.signal,
      );
      assert.equal(meter.count(healthy.text), input.maxTokens);
      await buyer.disconnect();
      await buyer.settled();
      const closed = await seller.close();
      assert.equal(closed.chargedAtomic, '1136');
      assert.equal(closed.refundedAtomic, '998864');
      assert.equal(
        (await f.buyer.reconcile(f.observe))?.transaction,
        closed.transaction,
      );
      assert.equal(await f.balance(f.terms.buyer), 1998864n);
      t.diagnostic(
        JSON.stringify({
          name,
          idle,
          paid: closed.chargedAtomic,
          refund: closed.refundedAtomic,
        }),
      );
    },
  );
  void test(
    'H150 three unbilled engines release together before channel reuse on ' +
      name,
    { timeout: timeoutMs },
    async (t) => {
      const engine = await launch(t, ollama, { slots: 4, timeoutMs });
      const { f, buyer, offers, quote, meter } = await qwenChannel(
        t,
        engine,
        4,
        {
          timeoutMs,
          blockTargetTokens: 8,
          requestsPerMinute: TRANSPORT_LIMITS.paidRequestsPerWindow,
        },
      );
      const seller = f.seller();
      const channelId = f.buyer.snapshot().channelId;
      const quotes = await Promise.all(
        [1, 2, 3].map((i) => quote(i, input.maxTokens)),
      );
      const { releaseUnbilled } = seller;
      assert.ok(releaseUnbilled);
      const ready = batchDeferred<void>();
      let releases = 0;
      let discarded = 0;
      seller.releaseUnbilled = async (id) => {
        const answer = await releaseUnbilled(id);
        if (answer && ++releases === quotes.length) ready.resolve();
        await within(ready.promise, timeoutMs / 2);
        return answer;
      };
      offers.generate(async (args) => {
        const generated = await engine.generate({
          ...args,
          onText: async () => {},
        });
        assert.ok(generated.text.length);
        discarded++;
        throw new Error(canary);
      });
      const trace = traceLaunch(f, quotes);
      const results = await Promise.allSettled(
        quotes.map((q) => buyer.execute(q, input, t.signal)),
      ).finally(() => trace.restore());
      const proof = trace.report(
        results,
        0,
        f.buyer.snapshot(),
        seller.snapshot(),
      );
      assert.ok(results.every((r) => r.status === 'rejected'));
      assert.equal(discarded, 3);
      assert.equal(releases, 3);
      assert.ok(proof.matches);
      for (const row of proof.groups)
        assert.ok(row.buyerDecline && row.sellerUnbilled);
      for (const side of [seller, f.buyer]) {
        assert.equal(side.snapshot().channelId, channelId);
        assert.equal(side.snapshot().reservedAtomic, '0');
        assert.equal(side.snapshot().cumulativeAtomic, '0');
      }
      seller.releaseUnbilled = releaseUnbilled;
      offers.generate((args) => engine.generate(args));
      const result = await buyer.execute(
        await quote(4, input.maxTokens),
        input,
        t.signal,
      );
      assert.equal(meter.count(result.text), input.maxTokens);
      assert.equal(offers.generations(), 4);
      assert.equal(f.buyer.snapshot().channelId, channelId);
      assert.deepEqual(f.buyer.snapshot(), seller.snapshot());
      await buyer.disconnect();
      await buyer.settled();
      const closed = await seller.close();
      assert.equal(closed.chargedAtomic, '376');
      assert.equal(closed.refundedAtomic, '999624');
      assert.equal(
        (await f.buyer.reconcile(f.observe))?.transaction,
        closed.transaction,
      );
      assert.equal(await f.balance(f.terms.buyer), 1999624n);
      t.diagnostic(
        JSON.stringify({
          name,
          releases,
          discarded,
          paid: closed.chargedAtomic,
          refund: closed.refundedAtomic,
        }),
      );
    },
  );
  void test(
    'H63 three failed executions retain separate phases and their approved prefixes on ' +
      name,
    { timeout: timeoutMs },
    async (t) => {
      const engine = await launch(t, ollama, { slots: 4, timeoutMs });
      const {
        f,
        service,
        buyer,
        offers,
        quote,
        meter,
        closeTransport,
        failures,
        execution,
      } = await qwenChannel(t, engine, 500, {
        timeoutMs,
        requestsPerMinute: TRANSPORT_LIMITS.paidRequestsPerWindow,
        blockTargetTokens: 8,
        observeFailures: true,
      });
      const id = f.buyer.snapshot().channelId;
      assert.ok(id);
      assert.equal(meter.chat(input.messages), 31);
      const seller = f.seller();
      const quotes = await Promise.all(
        [1, 2, 3, 4].map((i) => quote(i, input.maxTokens)),
      );
      const ids = quotes.map((q) => q.offer.requestId);
      const failure = new Error(canary);
      const injected = { model: 0, stream: 0, writer: 0 };
      const exchange = service.exchange.bind(service);
      service.exchange = (request, ...tail) => {
        if (request.method !== BATCH_METHODS.EXECUTE)
          return exchange(request, ...tail);
        const current = request.params.requestId;
        const blocks = tail[3];
        if (current === ids[1] && blocks)
          tail[3] = async (...args) => {
            await blocks(...args);
            injected.stream++;
            throw failure;
          };
        return exchange(request, ...tail);
      };
      offers.generate(async (args) => {
        if (execution.getStore() !== ids[0]) return engine.generate(args);
        const generated = await engine.generate({
          ...args,
          onText: async () => {},
        });
        assert.ok(generated.text.length);
        injected.model++;
        throw failure;
      });
      const checkpoint = seller.checkpoint.bind(seller);
      seller.checkpoint = async (intent) => {
        if (intent.bill.requestId === ids[2] && intent.index === 1) {
          injected.writer++;
          throw failure;
        }
        return checkpoint(intent);
      };
      const trace = traceLaunch(f, quotes);
      const results = await Promise.allSettled(
        quotes.map((q) => buyer.execute(q, input, t.signal)),
      ).finally(() => trace.restore());
      const proof = trace.report(
        results,
        0,
        f.buyer.snapshot(),
        seller.snapshot(),
      );
      t.diagnostic(JSON.stringify({ name, proof }));
      assert.deepEqual(
        results.map((r) => r.status),
        ['rejected', 'rejected', 'rejected', 'fulfilled'],
      );
      const evidence = check(failures, ids);
      assert.ok(proof.matches);
      assert.deepEqual(injected, { model: 1, stream: 1, writer: 1 });
      for (const [i, expected] of [0, 312, 312, 376].entries()) {
        const bill = f.buyer.acceptedBill?.(ids[i]!);
        assert.equal(Number(bill?.chargedAtomic ?? 0), expected);
      }
      for (const side of [seller, f.buyer]) {
        const snapshot = side.snapshot();
        assert.equal(snapshot.channelId, id);
        assert.equal(snapshot.cumulativeAtomic, '1000');
        assert.equal(snapshot.reservedAtomic, '0');
      }
      const next = await buyer.execute(
        await quote(5, input.maxTokens),
        input,
        t.signal,
      );
      assert.equal(meter.count(next.text), input.maxTokens);
      assert.equal(offers.generations(), 5);
      await buyer.disconnect();
      await buyer.settled();
      await closeTransport();
      await f.buyer.dispose();
      const local = await createBatchBuyer(f.buyerOptions);
      t.after(() => local.dispose());
      const peer = await createBatchSeller(f.sellerOptions);
      t.after(() => peer.dispose());
      for (const side of [local, peer]) {
        const snapshot = side.snapshot();
        assert.equal(snapshot.channelId, id);
        assert.equal(snapshot.cumulativeAtomic, '1376');
        assert.equal(snapshot.reservedAtomic, '0');
      }
      const closed = await peer.close();
      assert.equal(closed.chargedAtomic, '1376');
      assert.equal(closed.refundedAtomic, '998624');
      assert.equal(
        (await local.reconcile(f.observe))?.transaction,
        closed.transaction,
      );
      assert.equal(await f.balance(f.terms.buyer), 1998624n);
      t.diagnostic(
        JSON.stringify({
          name,
          evidence,
          paid: closed.chargedAtomic,
          refund: closed.refundedAtomic,
        }),
      );
    },
  );
}
