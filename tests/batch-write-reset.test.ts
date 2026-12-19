import assert from 'node:assert/strict';
import { test } from 'node:test';

import { observeControlReadiness } from '@gyblos/node/control-readiness';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  matchBatchChannelResponse,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  decodeBatchStreamEvent,
} from '@gyblos/protocol/batch-stream';
import { FREE_CHAT_ROLES, MODEL_IDENTITIES } from '@gyblos/protocol/constants';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockRequestDigest,
  type SessionCheckpoint,
} from '@gyblos/protocol/session-blocks';
import {
  BatchReadResetError,
  BatchWriteResetError,
  serveBatchChannelStream,
} from '@gyblos/transport-iroh/batch-server';
import type { ControlStream } from '@gyblos/transport-iroh/control-io';

import { blockTransportFixture } from './support/batch-block-transport';
import { batchQuote } from './support/batch-quote';

function memory(frame: Uint8Array) {
  let at = 0;
  const written: number[] = [];
  const stream: ControlStream = {
    recv: {
      async readExact(length) {
        const data = frame.slice(at, at + length);
        at += length;
        return [...data];
      },
      async read() {
        return [];
      },
    },
    send: {
      async writeAll(bytes) {
        written.push(...bytes);
      },
      async finish() {},
    },
  };
  return { stream, written };
}

async function executionCall(requestId: string) {
  const source = await batchQuote();
  const execution = buildBatchExecutionRequest(
    '11111111111111111111111111111111',
    source.quote,
    {
      messages: [{ role: FREE_CHAT_ROLES.USER, content: 'Hello' }],
      maxTokens: source.quote.offer.maxTokens,
    },
  );
  const call: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId,
    method: BATCH_METHODS.EXECUTE,
    params: execution,
  };
  return { source, execution, call };
}

void test('a whole-response write reset reaches generation as buyer cancellation', async () => {
  const { call } = await executionCall('56'.repeat(16));
  const wire = memory(encodeControlFrame(call, BATCH_CHANNEL.requestBytes));
  let writes = 0;
  wire.stream.send.writeAll = async (bytes) => {
    writes++;
    if (writes === 1) throw new Error('Synthetic stream reset');
    wire.written.push(...bytes);
  };
  let observed: unknown;
  await serveBatchChannelStream(
    wire.stream,
    {
      async exchange(_request, _peer, _signal, onDelta) {
        try {
          await onDelta?.('ok', BATCH_STREAM.events.DELTA);
        } catch (error) {
          observed = error;
          throw error;
        }
        assert.fail('reset write must not continue generation');
      },
    },
    '34'.repeat(32),
    () => {},
    new AbortController().signal,
    () => () => {},
  );
  assert.ok(observed instanceof BatchWriteResetError);
  assert.equal(observed.code, PAID_EXECUTION_CODES.CANCELLED);
  const event = decodeBatchStreamEvent(Uint8Array.from(wire.written));
  assert.equal(event.type, BATCH_STREAM.events.TERMINAL);
  if (event.type !== BATCH_STREAM.events.TERMINAL)
    assert.fail('Expected terminal response');
  await assert.rejects(matchBatchChannelResponse(event.response, call), {
    code: PAID_EXECUTION_CODES.CANCELLED,
    remote: true,
  });
});

void test('a checkpoint write reset reaches generation as buyer cancellation', async () => {
  const { source, execution, call } = await executionCall('78'.repeat(16));
  const requestDigest = await sessionBlockRequestDigest(execution);
  const checkpoint: SessionCheckpoint = {
    version: SESSION_BLOCKS.version,
    kind: SESSION_BLOCK_KINDS.CHECKPOINT,
    channelId: execution.channelId,
    requestId: execution.requestId,
    requestDigest,
    index: 0,
    text: 'ok',
    usage: { inputTokens: 1, outputTokens: 1 },
    bill: {
      requestId: execution.requestId,
      requestDigest,
      maxAtomic: source.quote.offer.maxAtomic,
      chargedAtomic: '1',
      cumulativeAtomic: '1',
    },
    terminal: null,
    salt: null,
  };
  const wire = memory(encodeControlFrame(call, BATCH_CHANNEL.requestBytes));
  wire.stream.send.writeAll = async () => {
    throw new Error('Synthetic stream reset');
  };
  let observed: unknown;
  await serveBatchChannelStream(
    wire.stream,
    {
      async exchange(_request, _peer, _signal, _onDelta, blocks) {
        assert.ok(blocks);
        try {
          await blocks(checkpoint, async () => {});
        } catch (error) {
          observed = error;
          throw error;
        }
        assert.fail('reset write must not continue generation');
      },
    },
    '34'.repeat(32),
    () => {},
    new AbortController().signal,
    () => () => {},
    () => true,
    { blocks: true },
  );
  assert.ok(observed instanceof BatchWriteResetError);
  assert.equal(observed.code, PAID_EXECUTION_CODES.CANCELLED);
});

void test('a checkpoint approval read reset reaches generation as buyer cancellation', async () => {
  const { source, execution, call } = await executionCall('9a'.repeat(16));
  const requestDigest = await sessionBlockRequestDigest(execution);
  const checkpoint: SessionCheckpoint = {
    version: SESSION_BLOCKS.version,
    kind: SESSION_BLOCK_KINDS.CHECKPOINT,
    channelId: execution.channelId,
    requestId: execution.requestId,
    requestDigest,
    index: 0,
    text: 'ok',
    usage: { inputTokens: 1, outputTokens: 1 },
    bill: {
      requestId: execution.requestId,
      requestDigest,
      maxAtomic: source.quote.offer.maxAtomic,
      chargedAtomic: '1',
      cumulativeAtomic: '1',
    },
    terminal: null,
    salt: null,
  };
  const wire = memory(encodeControlFrame(call, BATCH_CHANNEL.requestBytes));
  let checkpointWritten = false;
  wire.stream.send.writeAll = async (bytes) => {
    checkpointWritten = true;
    wire.written.push(...bytes);
  };
  wire.stream.recv.read = async () => {
    if (checkpointWritten) throw new Error('Synthetic stream reset');
    return [];
  };
  let observed: unknown;
  await serveBatchChannelStream(
    wire.stream,
    {
      async exchange(_request, _peer, _signal, _onDelta, blocks) {
        assert.ok(blocks);
        try {
          await blocks(checkpoint, async () => {});
        } catch (error) {
          observed = error;
          throw error;
        }
        assert.fail('reset read must not continue generation');
      },
    },
    '34'.repeat(32),
    () => {},
    new AbortController().signal,
    () => () => {},
    () => true,
    { blocks: true },
  );
  assert.ok(observed instanceof BatchReadResetError);
  assert.equal(observed.code, PAID_EXECUTION_CODES.CANCELLED);
});

void test('a remote block read reset is not buyer cancellation for the client', async (t) => {
  const f = await blockTransportFixture(t);
  f.accepted(async (intent) => {
    if (intent.index === 0) f.reset();
  });
  await assert.rejects(f.execute(), { code: PAID_EXECUTION_CODES.INTERNAL });
  assert.equal(f.prepared.length, 1);
});

void test('batch transport reset errors preserve seller readiness', async () => {
  for (const failure of [
    new BatchWriteResetError(),
    new BatchReadResetError(),
  ]) {
    const observed = observeControlReadiness(
      {
        describe: async () => ({
          name: 'synthetic',
          digest: 'synthetic',
          contextTokens: 2048,
        }),
        capabilities: () => ({
          reportsUsage: true,
          logprobs: false,
          cancellable: true,
          recountable: true,
          modelIdentity: MODEL_IDENTITIES.DIGEST,
        }),
        generate: async () => {
          throw failure;
        },
      },
      100,
      () => 1,
    );
    await assert.rejects(
      observed.engine.generate({ prompt: 'synthetic', maxTokens: 1 }),
      (error) => error === failure,
    );
    assert.equal(observed.readiness().validUntil, 100);
    await observed.stop();
  }
});
