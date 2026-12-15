import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
  buildBatchExecutionRequest,
  matchBatchChannelResponse,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  BATCH_STREAM,
  decodeBatchStreamEvent,
} from '@gyblos/protocol/batch-stream';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockRequestDigest,
  type SessionCheckpoint,
} from '@gyblos/protocol/session-blocks';
import { serveBatchChannelStream } from '@gyblos/transport-iroh/batch-server';
import type { ControlStream } from '@gyblos/transport-iroh/control-io';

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
          await onDelta?.('ok');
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
  assert.ok(observed instanceof BatchChannelError);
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
  assert.ok(observed instanceof BatchChannelError);
  assert.equal(observed.code, PAID_EXECUTION_CODES.CANCELLED);
});
