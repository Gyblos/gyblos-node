import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import type { SessionBlockIntent } from '@gyblos/protocol/session-blocks';

import { batchDeferred } from '../support/batch-deferred';
import { within } from '../support/test-deadline';
import { traceLaunch } from './channel-burst-proof';
import { benchmarkMessages, launch } from './channel-qwen-engine';
import { qwenChannel } from './channel-qwen-session';
import { verifyStreamCharges } from './channel-settlement';

const timeoutMs = 180000;
const settings = { slots: 2, timeoutMs };
const input = { messages: benchmarkMessages, maxTokens: 192 };

void test(
  'C03 a real llama.cpp exit during two streams preserves each signed prefix and the channel after restart',
  { timeout: timeoutMs },
  async (t) => {
    let child: ChildProcess | undefined;
    const engine = await launch(t, false, {
      ...settings,
      onReady: (owned: ChildProcess) => {
        child = owned;
      },
    });
    assert.ok(child?.pid, 'The test needs the handle of its own ready engine');
    const { f, buyer, offers, quote, meter, refresh } = await qwenChannel(
      t,
      engine,
      settings.slots,
      {
        timeoutMs,
        blockTargetTokens: 8,
        requestsPerMinute: TRANSPORT_LIMITS.paidRequestsPerWindow,
      },
    );
    const seller = f.seller();
    const channel = f.buyer.snapshot().channelId;
    const quotes = await Promise.all(
      [1, 2].map((i) => quote(i, input.maxTokens)),
    );
    const checkpoints: SessionBlockIntent[] = [];
    const accept = seller.acceptBlock.bind(seller);
    const observer = t.mock.method(
      seller,
      'acceptBlock',
      async (...args: Parameters<typeof accept>) => {
        await accept(...args);
        checkpoints.push(args[0]);
      },
    );
    const trace = traceLaunch(f, quotes);
    const first = quotes.map(() => batchDeferred<void>());
    const resume = batchDeferred<void>();
    const calls = Promise.allSettled(
      quotes.map((q, i) =>
        buyer.execute(q, input, t.signal, async (text) => {
          if (!text) return;
          first[i]!.resolve();
          await within(resume.promise, 30000);
        }),
      ),
    );
    try {
      await within(Promise.all(first.map((event) => event.promise)), 20000);
      assert.equal(offers.generations(), 2);
      assert.equal(child.exitCode, null);
      assert.equal(child.signalCode, null);
      assert.equal(child.killed, false);
      const closed = once(child, 'close');
      assert.ok(child.kill('SIGKILL'));
      await within(closed, 5000);
      assert.equal(child.signalCode, 'SIGKILL');
    } finally {
      resume.resolve();
      await calls;
      trace.restore();
      observer.mock.restore();
    }
    const results = await calls;
    const proof = trace.report(
      results,
      0,
      f.buyer.snapshot(),
      seller.snapshot(),
    );
    t.diagnostic(JSON.stringify({ proof }));
    assert.ok(proof.matches);
    assert.ok(results.every((r) => r.status === 'rejected'));
    for (const row of proof.groups) {
      assert.equal(row.outcome, PAID_EXECUTION_CODES.ENGINE);
      assert.ok(row.buyerStop && row.sellerRelease && !row.terminal);
      assert.equal(row.signed, row.accepted);
      assert.equal(row.signed, row.acknowledged);
    }
    const price = 8n;
    const verified = verifyStreamCharges(
      t,
      f.buyer,
      checkpoints,
      price,
      quotes.length,
    );
    const promptTokens = meter.chat(input.messages);
    for (const { usage, terminal } of checkpoints) {
      assert.equal(terminal, false);
      assert.equal(usage.inputTokens, promptTokens);
      assert.ok(usage.outputTokens > 0 && usage.outputTokens < input.maxTokens);
    }
    const prefixes = quotes.map((q) => {
      const bill = f.buyer.acceptedBill?.(q.offer.requestId);
      assert.ok(bill);
      assert.equal(bill.requestId, q.offer.requestId);
      return Number(bill.chargedAtomic);
    });
    const partial = prefixes.reduce((a, b) => a + b);
    assert.equal(BigInt(partial), verified);
    const check = (total: number) => {
      for (const peer of [f.buyer, seller]) {
        const state = peer.snapshot();
        assert.equal(state.channelId, channel);
        assert.equal(state.cumulativeAtomic, String(total));
        assert.equal(state.reservedAtomic, '0');
      }
    };
    check(partial);
    await launch(t, false, settings);
    refresh();
    const next = await quote(3, 16);
    const answer = await buyer.execute(
      next,
      { ...input, maxTokens: 16 },
      t.signal,
    );
    assert.equal(meter.count(answer.text), 16);
    assert.equal(
      f.buyer.acceptedBill?.(next.offer.requestId)?.chargedAtomic,
      '376',
    );
    assert.equal(offers.generations(), 3);
    for (const [i, q] of quotes.entries())
      assert.equal(
        f.buyer.acceptedBill?.(q.offer.requestId)?.chargedAtomic,
        String(prefixes[i]),
      );
    const total = partial + 376;
    check(total);
    await buyer.disconnect();
    await buyer.settled();
    const closed = await seller.close();
    assert.equal(closed.chargedAtomic, String(total));
    assert.equal(closed.refundedAtomic, String(1000000 - total));
    assert.equal(
      (await f.buyer.reconcile(f.observe))?.transaction,
      closed.transaction,
    );
    assert.equal(await f.balance(f.terms.buyer), BigInt(2000000 - total));
    t.diagnostic(
      JSON.stringify({ prefixes, total, refund: closed.refundedAtomic }),
    );
  },
);
