// Reusable paid streaming exposes live text before approval; cancellation never replays a prompt.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { runBatchSellerExecution } from '@gyblos/node/batch-session';
import {
  UnsentChannelRequestError,
  UnsentLongRequestError,
} from '@gyblos/node/buyer-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { EngineResult } from '@gyblos/protocol/engine';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockProduct } from './support/batch-block-product';
import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';
import { batchDeferred } from './support/batch-deferred';
import { sessionRig } from './support/batch-session';
import { within } from './support/test-deadline';

function result(text: string, inputTokens = 12): EngineResult {
  return {
    text,
    finishReason: ENGINE_DONE_REASONS.STOP,
    usage: {
      inputTokens,
      outputTokens: text.length,
      totalDurationNs: 0,
      loadDurationNs: 0,
      inputDurationNs: 0,
      outputDurationNs: 0,
    },
  };
}

void test('reusable streaming is versioned separately from the complete session-v2 wire', () => {
  assert.equal(BATCH_CHANNEL.alpn, 'gyblos/session/4');
  assert.equal(BATCH_CHANNEL.version, 4);
});

void test('live paid deltas precede completion and two requests reuse one deposit', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = batchDeferred<void>();
  const finish = batchDeferred<void>();
  const chunks: string[] = [];
  f.offers.generate(async (input) => {
    await input.onText?.('ok');
    await finish.promise;
    await input.onText?.('!');
    return result('ok!');
  });
  const approve = t.mock.method(f.rig.buyer, 'approve');
  const run = f
    .buyer()
    .execute(
      await f.quote(1),
      CONVERSATION_INPUT,
      new AbortController().signal,
      async (text: string) => {
        chunks.push(text);
        first.resolve();
      },
    );
  try {
    await within(first.promise, 5000);
    assert.deepEqual(chunks, ['ok']);
    assert.equal(approve.mock.callCount(), 0);
  } finally {
    finish.resolve();
    await run.catch(() => {});
  }
  assert.equal((await run).value.text, 'ok!');
  assert.deepEqual(chunks, ['ok', '!']);
  assert.equal(approve.mock.callCount(), 1);
  await f
    .buyer()
    .execute(
      await f.quote(2),
      CONVERSATION_INPUT,
      new AbortController().signal,
    );
  assert.equal(approve.mock.callCount(), 2);
  assert.deepEqual(f.rig.calls, ['deposit']);
  assert.equal(f.rig.buyer.snapshot().cumulativeAtomic, '30');
});

void test('cancel after the first streamed text preserves uncertainty without another approval or prompt', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const first = batchDeferred<void>();
  const released = batchDeferred<void>();
  const aborted = batchDeferred<void>();
  const chunks: string[] = [];
  f.offers.generate(async (input) => {
    input.signal?.addEventListener('abort', () => aborted.resolve(), {
      once: true,
    });
    await input.onText?.('ok');
    await released.promise;
    await input.onText?.('!');
    return result('ok!');
  });
  const approve = t.mock.method(f.rig.buyer, 'approve');
  const controller = new AbortController();
  const run = f
    .buyer()
    .execute(
      await f.quote(1),
      CONVERSATION_INPUT,
      controller.signal,
      async (text: string) => {
        chunks.push(text);
        first.resolve();
      },
    );
  void run.catch(() => {});
  try {
    await within(first.promise, 5000);
    controller.abort();
    await assert.rejects(run, { code: PAID_EXECUTION_CODES.CANCELLED });
    await within(aborted.promise, 5000);
  } finally {
    controller.abort();
    released.resolve();
    await run.catch(() => {});
  }
  assert.deepEqual(chunks, ['ok']);
  assert.equal(approve.mock.callCount(), 0);
  assert.equal(f.rig.buyer.snapshot().cumulativeAtomic, '0');
  await assert.rejects(
    f
      .buyer()
      .execute(
        await f.quote(2),
        CONVERSATION_INPUT,
        new AbortController().signal,
      ),
  );
  assert.equal(f.generated.length, 1);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('cancel releases an admitted stream even when its engine ignores the abort', async (t) => {
  const rig = await sessionRig();
  t.after(rig.dispose);
  const seller = rig.seller();
  await seller.open(await rig.buyer.open());
  const started = batchDeferred<void>();
  const release = batchDeferred<void>();
  const controller = new AbortController();
  const finish = t.mock.method(seller, 'finish');
  let stops = 0;
  const run = runBatchSellerExecution({
    seller,
    request: {
      requestId: '01'.repeat(16),
      requestDigest: '02'.repeat(32),
      maxAtomic: '10',
    },
    peer: rig.terms.buyerNodeId,
    verify: async () => {},
    outputTokens: 10,
    deadline: rig.now() + 10000,
    now: rig.now,
    signal: controller.signal,
    errors: {
      timeout: () => new Error('Synthetic timeout'),
      cancelled: () => new Error('Synthetic cancellation'),
    },
    nothing: { inputTokens: 0, outputTokens: 0, completed: false },
    charge: () => '0',
    open: () => ({
      generate: async () => {
        started.resolve();
        await release.promise;
        return '';
      },
      stop: () => {
        stops++;
      },
      measure: () => ({ inputTokens: 0, outputTokens: 0, completed: false }),
    }),
  });
  try {
    await started.promise;
    controller.abort();
    await within(run, 1000);
    assert.equal(stops, 1);
    assert.equal(finish.mock.callCount(), 1);
  } finally {
    release.resolve();
    await run;
  }
});

void test('a conflicting final engine text cannot approve the already streamed prefix', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const chunks: string[] = [];
  f.offers.generate(async (input) => {
    await input.onText?.('ok');
    return result('bad');
  });
  const approve = t.mock.method(f.rig.buyer, 'approve');
  await assert.rejects(
    f
      .buyer()
      .execute(
        await f.quote(1),
        CONVERSATION_INPUT,
        new AbortController().signal,
        async (text) => {
          chunks.push(text);
        },
      ),
  );
  assert.deepEqual(chunks, ['ok']);
  assert.equal(approve.mock.callCount(), 0);
  assert.equal(f.generated.length, 1);
});

void test('a failed consumer freezes publication and never signs or retries the prompt', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onText?.('ok!');
    return result('ok!');
  });
  const approve = t.mock.method(f.rig.buyer, 'approve');
  await assert.rejects(
    f
      .buyer()
      .execute(
        await f.quote(1),
        CONVERSATION_INPUT,
        new AbortController().signal,
        async () => {
          throw new Error('Synthetic disconnected consumer');
        },
      ),
  );
  assert.equal(approve.mock.callCount(), 0);
  assert.equal(f.generated.length, 1);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

void test('lost streamed approval ACK recovers only the original financial approval after restart', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onText?.('ok');
    await input.onText?.('!');
    return result('ok!');
  });
  const chunks: string[] = [];
  f.loseAck();
  await assert.rejects(
    f
      .buyer()
      .execute(
        await f.quote(1),
        CONVERSATION_INPUT,
        new AbortController().signal,
        async (text) => {
          chunks.push(text);
        },
      ),
  );
  assert.deepEqual(chunks, ['ok', '!']);
  const before = f.rig.buyer.snapshot();
  await f.restart();
  assert.equal(await f.buyer().unresolved(), false);
  assert.equal(
    f.rig.seller().snapshot().cumulativeAtomic,
    before.cumulativeAtomic,
  );
  assert.equal(f.generated.length, 1);
  assert.deepEqual(f.rig.calls, ['deposit']);
});

async function stepped(steps: number, stepMs: number, maxTokens: number) {
  const f = await batchConversation();
  f.offers.generate(async (input) => {
    for (const text of ['o', 'k', '!'].slice(0, steps)) {
      f.rig.time(f.rig.now() + stepMs);
      await input.onText?.(text);
    }
    return result('ok!');
  });
  const quote =
    maxTokens > 128
      ? await f.quote(1, { maxTokens, maxAtomic: '1000' })
      : await f.quote(1);
  return {
    f,
    run: () =>
      f
        .buyer()
        .execute(
          quote,
          { ...CONVERSATION_INPUT, maxTokens },
          new AbortController().signal,
        ),
  };
}

void test('an active long paid generation can finish past three minutes within its own deadline', async (t) => {
  const { f, run } = await stepped(3, 62_000, 256);
  t.after(f.close);
  assert.equal((await run()).value.text, 'ok!');
});

void test('a paid generation is cut at its absolute deadline even while it keeps producing text', async (t) => {
  const long = await stepped(3, 70_000, 256);
  t.after(long.f.close);
  await assert.rejects(long.run(), { code: PAID_EXECUTION_CODES.TIMEOUT });
  const short = await stepped(3, 90_000, CONVERSATION_INPUT.maxTokens);
  t.after(short.f.close);
  await assert.rejects(short.run(), { code: PAID_EXECUTION_CODES.TIMEOUT });
});

void test('a legacy seller cannot receive a deposit for an extended paid request', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const original = f.service.exchange.bind(f.service);
  t.mock.method(
    f.service,
    'exchange',
    (...args: Parameters<typeof original>) => {
      if ('agentLimits' in args[0].params) throw new Error('legacy parser');
      return original(...args);
    },
  );
  await assert.rejects(
    f
      .buyer()
      .execute(
        await f.quote(1, { maxTokens: 256, maxAtomic: '1000' }),
        { ...CONVERSATION_INPUT, maxTokens: 256 },
        new AbortController().signal,
      ),
    (error: unknown) => {
      assert.ok(error instanceof UnsentLongRequestError);
      const view = classifyPaidError(error);
      assert.equal(view?.neverSent, true);
      assert.match(view?.detail ?? '', /older Gyblos version/);
      assert.match(view?.detail ?? '', /128 output tokens or fewer/);
      return true;
    },
  );
  assert.deepEqual(f.rig.calls, []);
  const next = await f
    .buyer()
    .execute(
      await f.quote(2),
      CONVERSATION_INPUT,
      new AbortController().signal,
    );
  assert.ok(next.value.text);
});

void test('expiry during the final local recount releases the unsent delegated request', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const manager = f.buyer();
  await manager.execute(
    await f.quote(1),
    CONVERSATION_INPUT,
    new AbortController().signal,
  );
  const quote = await f.quote(2, { maxTokens: 256, maxAtomic: '1000' });
  const chat = f.meter.chat.bind(f.meter);
  let counts = 0;
  t.mock.method(f.meter, 'chat', (...args: Parameters<typeof chat>) => {
    if (++counts === 2) f.rig.time(quote.offer.expiresAt);
    return chat(...args);
  });
  await assert.rejects(
    manager.execute(
      quote,
      { ...CONVERSATION_INPUT, maxTokens: 256 },
      new AbortController().signal,
    ),
    UnsentChannelRequestError,
  );
  assert.equal(f.generated.length, 1);
});

void test('a seller reports hidden engine activity before the first payable checkpoint', async (t) => {
  let activity = 0;
  const f = await blockProduct({
    progress: () => {
      activity++;
    },
  });
  t.after(f.close);
  f.offers.generate(async (input) => {
    await input.onFragment?.();
    await input.onText?.('ok');
    return result('ok', 2);
  });
  const quote = await f.offers.quote(1, {
    maxTokens: 256,
    prices: { inputAtomicPerMtok: '1000000', outputAtomicPerMtok: '1000000' },
    maxAtomic: '300',
  });
  const visible: string[] = [];
  const reply = await f.buyer.execute(
    quote,
    { ...f.offers.input, maxTokens: 256 },
    undefined,
    async (text) => {
      visible.push(text);
    },
  );
  assert.equal(reply.text, 'ok');
  assert.deepEqual(visible, ['ok']);
  assert.equal(activity, 2);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '4');
});
