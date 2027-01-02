// One unsigned block at a time on the execution stream; the service persists approval before this layer ACKs.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  answerBudgetBytes,
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchError,
  batchFail,
  requestBudgetBytes,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { encodeControlFrame } from '@gyblos/protocol/control-framing';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  encodeSessionBlock,
  sealSessionCheckpoint,
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockDigest,
  sessionBlockRequestDigest,
  type SessionBlockBinding,
  type SessionBlockFrame,
  type SessionCheckpoint,
} from '@gyblos/protocol/session-blocks';

import {
  blockBudget,
  matchBlockBinding,
  readSessionBlock,
  type BlockStage,
} from './batch-block-io';
import type { BatchBlockExchange } from './batch-block-types';
import { readBatchReset, writeBatchFrame } from './batch-io';
import { engineProgress } from './batch-progress';
import type { BatchChannelService } from './batch-server';
import { IROH_DEADLINES } from './constants';
import type { ControlStream } from './control-io';

interface BlockWriter {
  stream: ControlStream;
  binding: SessionBlockBinding;
  check: () => void;
  stage: BlockStage;
  received: ReturnType<typeof blockBudget>;
  written: ReturnType<typeof blockBudget>;
  index: number;
  ended: boolean;
  active: boolean;
  failed: boolean;
  broken: boolean;
  progressing?: Promise<void>;
}
async function writeBlock(
  state: BlockWriter,
  frame: SessionBlockFrame,
  reserve: number = BATCH_STREAM.errorReserveBytes,
) {
  const bytes = encodeSessionBlock(frame);
  state.written(bytes.length, reserve);
  state.check();
  try {
    await state.stage(
      writeBatchFrame(state.stream, bytes),
      IROH_DEADLINES.egressMs,
    );
  } catch (error) {
    state.broken = true;
    throw error;
  }
  state.check();
}
async function confirmCheckpoint(
  state: BlockWriter,
  expected: SessionBlockFrame,
) {
  const frame = await readSessionBlock(
    state.stream,
    Math.min(CONTROL_LIMITS.requestBytes, state.received.remaining()) -
      CONTROL_LIMITS.prefixBytes,
    state.check,
    state.stage,
    BATCH_SESSION_DEFAULTS.operationMs,
    readBatchReset,
  );
  const bytes = encodeSessionBlock(frame);
  state.received(bytes.length);
  if (!Buffer.from(bytes).equals(encodeSessionBlock(expected)))
    return batchFail(SESSION_CODES.BINDING);
}
async function exchangeCheckpoint(
  state: BlockWriter,
  value: SessionCheckpoint,
  accept: Parameters<BatchBlockExchange>[1],
  acknowledged?: () => void,
) {
  if (state.active || state.ended || state.failed)
    return batchFail(SESSION_CODES.BUSY);
  state.active = true;
  try {
    await state.progressing;
    matchBlockBinding(value, state.binding, state.index);
    const digest = await sessionBlockDigest(value);
    const ack: SessionBlockFrame = {
      ...state.binding,
      version: SESSION_BLOCKS.version,
      index: state.index,
      kind: SESSION_BLOCK_KINDS.ACK,
      blockDigest: digest,
      cumulativeAtomic: value.bill.cumulativeAtomic,
    };
    const revealBytes = value.terminal ? encodeSessionBlock(value).length : 0;
    state.check();
    await writeBlock(
      state,
      value.terminal ? await sealSessionCheckpoint(value) : value,
      encodeSessionBlock(ack).length +
        revealBytes +
        BATCH_STREAM.errorReserveBytes,
    );
    const approval = await readSessionBlock(
      state.stream,
      Math.min(
        CONTROL_LIMITS.requestBytes - CONTROL_LIMITS.prefixBytes,
        state.received.remaining() - CONTROL_LIMITS.prefixBytes,
      ),
      state.check,
      state.stage,
      BATCH_SESSION_DEFAULTS.operationMs,
      readBatchReset,
    );
    state.received(encodeSessionBlock(approval).length);
    matchBlockBinding(approval, state.binding, state.index);
    if (
      approval.kind !== SESSION_BLOCK_KINDS.APPROVAL ||
      approval.blockDigest !== digest ||
      approval.voucher.maxClaimableAmount !== value.bill.cumulativeAtomic
    )
      return batchFail(SESSION_CODES.BINDING);
    await state.stage(
      accept(approval.voucher),
      BATCH_SESSION_DEFAULTS.operationMs,
    );
    state.check();
    await writeBlock(state, ack, revealBytes + BATCH_STREAM.errorReserveBytes);
    if (acknowledged) {
      await confirmCheckpoint(state, ack);
      acknowledged();
      if (!value.terminal)
        await confirmCheckpoint(state, {
          ...state.binding,
          version: SESSION_BLOCKS.version,
          index: state.index,
          kind: SESSION_BLOCK_KINDS.PROGRESS,
        });
    }
    if (value.terminal) await writeBlock(state, value);
    state.ended = value.terminal !== null;
    state.index++;
  } catch (error) {
    state.failed = true;
    throw error;
  } finally {
    state.active = false;
  }
}
async function progress(state: BlockWriter) {
  if (state.active || state.ended || state.failed || state.progressing) return;
  state.progressing = writeBlock(state, {
    ...state.binding,
    version: SESSION_BLOCKS.version,
    index: state.index,
    kind: SESSION_BLOCK_KINDS.PROGRESS,
  });
  try {
    await state.progressing;
  } finally {
    state.progressing = undefined;
  }
}
export async function streamBatchBlocks(
  request: Extract<
    BatchChannelRequest,
    { method: typeof BATCH_METHODS.EXECUTE }
  >,
  stream: ControlStream,
  service: BatchChannelService,
  peer: string,
  signal: AbortSignal,
  check: () => void,
  stage: BlockStage,
) {
  const binding = {
    channelId: request.params.channelId,
    requestId: request.params.requestId,
    requestDigest: await sessionBlockRequestDigest(request.params),
  };
  const { maxTokens } = request.params.input;
  const state: BlockWriter = {
    stream,
    binding,
    check,
    stage,
    index: 0,
    ended: false,
    active: false,
    failed: false,
    broken: false,
    received: blockBudget(
      requestBudgetBytes(request.params.input),
      encodeControlFrame(request, BATCH_CHANNEL.requestBytes).length,
    ),
    written: blockBudget(
      answerBudgetBytes(BATCH_CHANNEL.responseBytes, maxTokens),
    ),
  };
  try {
    await service.exchange(
      request,
      peer,
      signal,
      undefined,
      (value, accept, acknowledged) =>
        exchangeCheckpoint(state, value, accept, acknowledged),
      true,
      undefined,
      engineProgress(request, () => progress(state)),
    );
    check();
    if (!state.ended || state.active || state.failed) return batchFail();
    if ((await stage(stream.recv.read(1), IROH_DEADLINES.ingressMs)).length)
      return batchFail();
    check();
    await stage(stream.send.finish(), IROH_DEADLINES.egressMs);
    check();
  } catch (error) {
    await state.progressing?.catch(() => undefined);
    if (signal.aborted || state.ended || state.broken) throw error;
    const frame: SessionBlockFrame = {
      ...binding,
      version: SESSION_BLOCKS.version,
      index: Math.min(state.index, SESSION_BLOCKS.maxBlocks - 1),
      kind: SESSION_BLOCK_KINDS.FAILURE,
      code: batchError(error).code,
    };
    await writeBlock(state, frame, 0);
    await stage(stream.send.finish(), IROH_DEADLINES.egressMs);
  }
}
