import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  answerBudgetBytes,
  BATCH_CHANNEL,
  BATCH_METHODS,
  BatchChannelError,
  batchChannelResponse,
  batchFail,
  requestBudgetBytes,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { CONTROL_LIMITS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { cacheUsageEnabled } from '@gyblos/protocol/pricing-v2';
import {
  createSessionBlockVerifier,
  encodeSessionBlock,
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockRequestDigest,
  type SessionBlockBinding,
  type SessionBlockFrame,
  type SessionBlockIntent,
  type SessionCheckpoint,
  type SessionSealed,
} from '@gyblos/protocol/session-blocks';

import {
  blockBudget,
  matchBlockBinding,
  readSessionBlock,
  type BlockStage,
} from './batch-block-io';
import type { BatchBlockClient } from './batch-block-types';
import { IROH_DEADLINES } from './constants';
import { controlDeadline, type ControlStream } from './control-io';

function reportedFailure(
  frame: SessionBlockFrame,
  binding: SessionBlockBinding,
  index: number,
) {
  matchBlockBinding(frame, binding, index);
  if (frame.kind === SESSION_BLOCK_KINDS.FAILURE)
    throw new BatchChannelError(frame.code, true);
}
type ExecutionRequest = Extract<
  BatchChannelRequest,
  { method: typeof BATCH_METHODS.EXECUTE }
>;
interface BlockReader {
  stream: ControlStream;
  request: ExecutionRequest;
  options: BatchBlockClient;
  binding: SessionBlockBinding;
  verifier: ReturnType<typeof createSessionBlockVerifier>;
  outgoing: ReturnType<typeof blockBudget>;
  incoming: ReturnType<typeof blockBudget>;
  check: () => void;
  stage: BlockStage;
  onDelta: (text: string) => Promise<void>;
  index: number;
  progress: () => void;
}
async function nextFrame(state: BlockReader, waitMs: number) {
  const maximum =
    Math.min(BATCH_CHANNEL.responseBytes, state.incoming.remaining()) -
    CONTROL_LIMITS.prefixBytes;
  if (maximum <= 0) return batchFail(SESSION_CODES.LIMIT);
  const frame = await readSessionBlock(
    state.stream,
    maximum,
    state.check,
    state.stage,
    waitMs,
  );
  state.incoming(encodeSessionBlock(frame).length);
  return frame;
}
async function nextBlock(state: BlockReader) {
  state.check();
  let frame = await nextFrame(state, TRANSPORT_TIMEOUTS.requestMs);
  while (frame.kind === SESSION_BLOCK_KINDS.PROGRESS) {
    matchBlockBinding(frame, state.binding, state.index);
    state.progress();
    frame = await nextFrame(state, TRANSPORT_TIMEOUTS.requestMs);
  }
  reportedFailure(frame, state.binding, state.index);
  if (
    frame.kind !== SESSION_BLOCK_KINDS.CHECKPOINT &&
    frame.kind !== SESSION_BLOCK_KINDS.SEALED
  )
    return batchFail();
  if (
    frame.usage.cachedInputTokens !== undefined &&
    !cacheUsageEnabled(state.request.params.quote.offer)
  )
    return batchFail(SESSION_CODES.BINDING);
  if (
    frame.usage.outputTokens > state.request.params.input.maxTokens ||
    frame.usage.inputTokens + frame.usage.outputTokens >
      state.request.params.quote.offer.model.contextTokens
  )
    return batchFail(SESSION_CODES.LIMIT);
  return frame.kind === SESSION_BLOCK_KINDS.SEALED
    ? state.verifier.acceptSealed(frame)
    : state.verifier.accept(frame);
}
async function confirmCheckpoint(state: BlockReader, frame: SessionBlockFrame) {
  const bytes = encodeSessionBlock(frame);
  state.outgoing(bytes.length);
  await state.stage(
    state.stream.send.writeAll([...bytes]),
    IROH_DEADLINES.egressMs,
  );
  state.check();
}
async function approveBlock(
  state: BlockReader,
  block: SessionCheckpoint | SessionSealed,
  digest: string,
) {
  state.check();
  const intent: SessionBlockIntent = {
    index: state.index,
    digest,
    bill: block.bill,
    usage: {
      inputTokens: block.usage.inputTokens,
      outputTokens: block.usage.outputTokens,
    },
    terminal: block.kind === SESSION_BLOCK_KINDS.SEALED,
  };
  const signing = state.options.approve(intent, state.check);
  try {
    const voucher = await state.stage(
      signing,
      BATCH_SESSION_DEFAULTS.operationMs,
    );
    state.check();
    if (
      voucher.channelId !== state.binding.channelId ||
      voucher.maxClaimableAmount !== block.bill.cumulativeAtomic
    )
      return batchFail(SESSION_CODES.BINDING);
    const approval = {
      version: SESSION_BLOCKS.version,
      ...state.binding,
      index: state.index,
      kind: SESSION_BLOCK_KINDS.APPROVAL,
      blockDigest: digest,
      voucher,
    };
    const bytes = encodeSessionBlock(approval);
    state.outgoing(bytes.length);
    await state.stage(
      state.stream.send.writeAll([...bytes]),
      IROH_DEADLINES.egressMs,
    );
    state.check();
    const ack = await nextFrame(state, BATCH_SESSION_DEFAULTS.operationMs);
    reportedFailure(ack, state.binding, state.index);
    state.verifier.acknowledge(ack);
    await state.stage(
      state.options.acknowledge(intent),
      BATCH_SESSION_DEFAULTS.operationMs,
    );
    state.check();
    if (state.options.verification.channelTotal)
      await confirmCheckpoint(state, ack);
  } catch (error) {
    if (block.kind === SESSION_BLOCK_KINDS.CHECKPOINT)
      await signedText(state.onDelta, block.text, signing);
    throw error;
  }
}
async function signedText(
  onDelta: (text: string) => Promise<void>,
  text: string,
  signing: Promise<unknown>,
) {
  await controlDeadline(
    () => signing.then(() => onDelta(text)),
    IROH_DEADLINES.egressMs,
    () => undefined,
  ).catch(() => undefined);
}
async function deliver(state: BlockReader, block: SessionCheckpoint) {
  // A consumer is not owned financial work: cancellation cannot wait for arbitrary application code.
  await state.stage(state.onDelta(block.text), IROH_DEADLINES.egressMs, false);
  state.check();
}
async function revealBlock(state: BlockReader) {
  const frame = await nextFrame(state, BATCH_SESSION_DEFAULTS.operationMs);
  reportedFailure(frame, state.binding, state.index);
  const block = await state.verifier.reveal(frame);
  state.options.revealed?.();
  state.check();
  const response = await batchChannelResponse(state.request, {
    value: block.terminal,
    bill: block.bill,
  });
  await deliver(state, block);
  return response;
}
async function completeTranscript(
  state: BlockReader,
  response: Awaited<ReturnType<typeof batchChannelResponse>>,
) {
  await state.stage(state.stream.send.finish(), IROH_DEADLINES.egressMs);
  state.check();
  if (
    (await state.stage(state.stream.recv.read(1), IROH_DEADLINES.ingressMs))
      .length
  )
    return batchFail();
  state.check();
  state.verifier.finish();
  return response;
}
export async function readBatchBlocks(
  stream: ControlStream,
  request: ExecutionRequest,
  options: BatchBlockClient,
  signal: AbortSignal,
  check: () => void,
  stage: BlockStage,
  onDelta: (text: string) => Promise<void>,
  initialBytes: number,
  progress: () => void,
) {
  const binding = {
    channelId: request.params.channelId,
    requestId: request.params.requestId,
    requestDigest: await sessionBlockRequestDigest(request.params),
  };
  matchBlockBinding({ ...options.verification.binding, index: 0 }, binding, 0);
  if (
    options.verification.request.maxAtomic !==
    request.params.quote.offer.maxAtomic
  )
    return batchFail(SESSION_CODES.BINDING);
  const verifier = createSessionBlockVerifier(options.verification);
  const { maxTokens } = request.params.input;
  const state: BlockReader = {
    stream,
    request,
    options,
    binding,
    verifier,
    check,
    stage,
    onDelta,
    outgoing: blockBudget(
      requestBudgetBytes(request.params.input),
      initialBytes,
    ),
    incoming: blockBudget(
      answerBudgetBytes(BATCH_CHANNEL.responseBytes, maxTokens),
    ),
    index: 0,
    progress,
  };
  const poison = () => {
    try {
      verifier.finish();
    } catch {
      /* Preserve the primary static transport error. */
    }
  };
  signal.addEventListener('abort', poison, { once: true });
  if (signal.aborted) poison();
  try {
    for (;;) {
      const { block, digest } = await nextBlock(state);
      await approveBlock(state, block, digest);
      if (block.kind === SESSION_BLOCK_KINDS.SEALED)
        return await completeTranscript(state, await revealBlock(state));
      await deliver(state, block);
      if (state.options.verification.channelTotal)
        await confirmCheckpoint(state, {
          ...state.binding,
          version: SESSION_BLOCKS.version,
          index: state.index,
          kind: SESSION_BLOCK_KINDS.PROGRESS,
        });
      state.index++;
    }
  } finally {
    signal.removeEventListener('abort', poison);
    poison();
  }
}
