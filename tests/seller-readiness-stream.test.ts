import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { observeControlReadiness } from '@gyblos/node/control-readiness';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import {
  ENGINE_ERROR_CODES,
  FREE_CHAT_ROLES,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { serveBatchChannelStream } from '@gyblos/transport-iroh/batch-server';
import type { ControlStream } from '@gyblos/transport-iroh/control-io';
import { serveFreeExecutionStream } from '@gyblos/transport-iroh/free-server';

import { batchDeferred } from './support/batch-deferred';
import { batchStreamFixture } from './support/batch-stream-fixture';
import { streamResult } from './support/free-stream-seller';

void test('aborted generations drain without admitting more work or accepting late results', async () => {
  const first = batchDeferred<void>();
  const second = batchDeferred<void>();
  let calls = 0;
  const observed = observeControlReadiness(
    {
      describe: async () => assert.fail(),
      capabilities: () => assert.fail(),
      async generate() {
        calls++;
        if (calls === 1) await first.promise;
        else if (calls === 2) await second.promise;
        return streamResult();
      },
    },
    100,
    () => 1,
  );
  const a = new AbortController();
  const b = new AbortController();
  a.signal.addEventListener('abort', (event) =>
    event.stopImmediatePropagation(),
  );
  const input = { prompt: 'synthetic', maxTokens: 1 };
  const runningA = observed.engine.generate({ ...input, signal: a.signal });
  const runningB = observed.engine.generate({ ...input, signal: b.signal });
  assert.equal(calls, 2);
  a.abort();
  assert.equal(observed.readiness().busy, true);
  b.abort();
  assert.equal(observed.readiness().busy, false);
  for (let index = 0; index < 3; index++)
    await assert.rejects(observed.engine.generate(input), {
      code: ENGINE_ERROR_CODES.UNAVAILABLE,
    });
  assert.equal(calls, 2);
  first.resolve();
  await assert.rejects(runningA, (error) => error === a.signal.reason);
  assert.equal(observed.readiness().validUntil, 0);
  second.resolve();
  await assert.rejects(runningB, (error) => error === b.signal.reason);
  assert.equal(observed.readiness().validUntil, 100);
  await observed.engine.generate(input);
  assert.equal(calls, 3);
  await observed.stop();
});

void test('records are refreshed as soon as an answer ends, without waiting a tick or checking the engine', async () => {
  const model = { name: 'synthetic', contextTokens: 100 };
  const observed = observeControlReadiness(
    {
      describe: async () => model,
      capabilities: () => assert.fail(),
      generate: async () => streamResult(),
    },
    100,
    () => 1,
    {
      model,
      tickMs: 60_000,
      renewBeforeMs: 1,
      check: async () => assert.fail(),
    },
  );
  const refreshed = batchDeferred<void>();
  let updates = 0;
  observed.start(async () => {
    updates++;
    refreshed.resolve();
  });
  try {
    await observed.engine.generate({ prompt: 'synthetic', maxTokens: 1 });
    await Promise.race([refreshed.promise, delay(1000)]);
    assert.equal(updates, 1);
  } finally {
    await observed.stop();
  }
});

async function frame(free: boolean, blocks: boolean) {
  if (free) {
    const vector: unknown = JSON.parse(
      await readFile(
        new URL(
          import.meta
            .resolve('@gyblos/protocol/vectors/free-execution-v4.json'),
        ),
        'utf8',
      ),
    );
    assert.ok(
      vector &&
        typeof vector === 'object' &&
        'requestFrameHex' in vector &&
        typeof vector.requestFrameHex === 'string',
    );
    return Buffer.from(vector.requestFrameHex, 'hex');
  }
  const { request } = await batchStreamFixture();
  if (blocks)
    request.params.input.messages = [
      { role: FREE_CHAT_ROLES.USER, content: 'x'.repeat(70 * 1024) },
    ];
  return encodeControlFrame(request, BATCH_CHANNEL.requestBytes);
}

async function exercise(
  channel: 'free' | 'paid' | 'blocks',
  failure: 'reset' | 'idle' | 'egress',
) {
  const free = channel === 'free';
  const blocks = channel === 'blocks';
  const bytes = await frame(free, blocks);
  let offset = 0;
  let writes = 0;
  let aborted: boolean | undefined;
  let reason: unknown;
  const closed = batchDeferred<void>();
  const stream: ControlStream = {
    recv: {
      async readExact(size) {
        const part = bytes.slice(offset, offset + size);
        offset += size;
        return [...part];
      },
      async read() {
        return [];
      },
    },
    send: {
      async writeAll() {
        writes++;
        if (failure !== 'reset') await closed.promise;
        throw new Error('synthetic stream reset');
      },
      async finish() {},
    },
  };
  const observed = observeControlReadiness(
    {
      describe: async () => assert.fail(),
      capabilities: () => assert.fail(),
      async generate(input) {
        try {
          if (blocks) await input.onFragment!();
          else await input.onText!('hello');
          assert.fail();
        } finally {
          aborted = input.signal?.aborted;
          reason = input.signal?.reason;
        }
      },
    },
    100,
    () => 1,
  );
  async function run(
    signal: AbortSignal,
    onText?: (text: string) => Promise<void>,
    onFragment?: () => Promise<void>,
  ): Promise<never> {
    await observed.engine.generate({
      prompt: 'synthetic',
      maxTokens: 1,
      signal,
      onText,
      onFragment,
    });
    assert.fail();
  }
  const limits = failure === 'idle' ? { requestMs: 50 } : { egressMs: 50 };
  const external = new AbortController();
  const enter = () => () => {};
  if (free) {
    await serveFreeExecutionStream(
      stream,
      {
        respond: async () => assert.fail(),
        stream: (_request, _peer, signal, onText) => run(signal, onText),
      },
      'peer',
      closed.resolve,
      external.signal,
      enter,
      undefined,
      limits,
      true,
    );
  } else {
    await serveBatchChannelStream(
      stream,
      {
        exchange: (
          _request,
          _peer,
          signal,
          onText,
          _blocks,
          _mode,
          _route,
          onFragment,
        ) =>
          run(
            signal,
            onText && ((text) => onText(text, BATCH_STREAM.events.DELTA)),
            onFragment,
          ),
      },
      'peer',
      closed.resolve,
      external.signal,
      enter,
      undefined,
      { ...limits, blocks },
    );
  }
  assert.ok(writes > 0);
  assert.equal(observed.readiness().validUntil, failure === 'reset' ? 100 : 0);
  assert.equal(aborted, failure !== 'reset');
  if (failure !== 'reset') {
    assert.ok(reason instanceof Error && 'code' in reason);
    assert.equal(
      reason.code,
      free ? FREE_EXECUTION_CODES.TIMEOUT : PAID_EXECUTION_CODES.TIMEOUT,
    );
  }
}

void test('a reset during paid onText keeps readiness', () =>
  exercise('paid', 'reset'));
void test('a reset during block onFragment keeps readiness', () =>
  exercise('blocks', 'reset'));
void test('a reset during free onText keeps readiness', () =>
  exercise('free', 'reset'));
void test('a paid idle deadline invalidates readiness', () =>
  exercise('paid', 'idle'));
void test('a paid egress deadline invalidates readiness', () =>
  exercise('paid', 'egress'));
void test('a free egress deadline invalidates readiness', () =>
  exercise('free', 'egress'));
