// Enforces one outstanding checkpoint; independent metering and durable approval remain required ports.
import { batchError, batchFail } from './batch-channel-validation';
import { answerBudgetBytes, BATCH_CHANNEL } from './batch/constants';
import { canonicalJson } from './canonical';
import { CONTROL_LIMITS, FREE_EXECUTION } from './constants';
import { controlAtomic, controlInteger } from './control-validation';
import type { ExecutionResult } from './free-execution-types';
import { SESSION_CODES, type SessionRequest } from './payment-session';
import {
  parseSessionBlock,
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockDigest,
  type SessionBlockBinding,
  type SessionCheckpoint,
  type SessionSealed,
} from './session-block-wire';

type Verified = SessionCheckpoint['usage'] & {
  chargedAtomic: string;
};
export interface SessionBlockVerification {
  binding: SessionBlockBinding;
  request: SessionRequest;
  baseAtomic: string;
  channelTotal?(): string;
  depositAtomic: string;
  maxTokens: number;
  blockTargetTokens: number;
  verify(text: string, terminal: ExecutionResult | null): Promise<Verified>;
  claim(usage: SessionSealed['usage']): Promise<Verified>;
}
interface Transcript {
  binding: SessionBlockBinding;
  request: SessionRequest;
  base: bigint;
  channelTotal?: SessionBlockVerification['channelTotal'];
  deposit: bigint;
  maximum: bigint;
  maxTokens: number;
  blockTargetTokens: number;
  verify: SessionBlockVerification['verify'];
  claim: SessionBlockVerification['claim'];
  sealed?: SessionSealed;
  text: string;
  index: number;
  charged: bigint;
  outputTokens: number;
  inputTokens?: number;
  working: boolean;
  ended: boolean;
  failed: boolean;
  wireBytes: number;
  outputBytes: number;
  pending?: { digest: string; total: string };
}
function bound(
  state: Transcript,
  row: SessionBlockBinding & { index: number },
) {
  if (
    row.channelId !== state.binding.channelId ||
    row.requestId !== state.binding.requestId ||
    row.requestDigest !== state.binding.requestDigest ||
    row.index !== state.index
  )
    return batchFail(SESSION_CODES.BINDING);
}
function budget(state: Transcript, value: unknown) {
  state.wireBytes +=
    new TextEncoder().encode(canonicalJson(value)).length +
    CONTROL_LIMITS.prefixBytes;
  if (
    state.wireBytes >
    answerBudgetBytes(SESSION_BLOCKS.frameBytes, state.maxTokens)
  )
    return batchFail(SESSION_CODES.LIMIT);
}
function checked(
  state: Transcript,
  block: Pick<SessionCheckpoint, 'usage' | 'bill'>,
  terminal: boolean,
  verified: Verified,
) {
  const amount = BigInt(controlAtomic(verified.chargedAtomic));
  const total = state.channelTotal
    ? BigInt(controlAtomic(state.channelTotal())) + amount - state.charged
    : state.base + amount;
  if (
    block.usage.inputTokens !== verified.inputTokens ||
    block.usage.outputTokens !== verified.outputTokens ||
    block.usage.cachedInputTokens !== verified.cachedInputTokens ||
    (state.inputTokens !== undefined &&
      block.usage.inputTokens !== state.inputTokens) ||
    block.bill.maxAtomic !== state.request.maxAtomic ||
    block.bill.chargedAtomic !== verified.chargedAtomic ||
    BigInt(block.bill.cumulativeAtomic) !== total
  )
    return batchFail(SESSION_CODES.BINDING);
  if (
    amount < state.charged ||
    amount > state.maximum ||
    total > state.deposit ||
    verified.outputTokens < state.outputTokens ||
    verified.outputTokens > state.maxTokens ||
    (terminal &&
      verified.outputTokens - state.outputTokens >
        (state.index === 0
          ? SESSION_BLOCKS.unstableTailTokens
          : state.blockTargetTokens + SESSION_BLOCKS.unstableTailTokens)) ||
    (!terminal && verified.outputTokens === state.outputTokens)
  )
    return batchFail(SESSION_CODES.LIMIT);
  return amount;
}
function idle(state: Transcript) {
  if (
    state.working ||
    state.pending ||
    state.sealed ||
    state.ended ||
    state.failed
  )
    return batchFail(SESSION_CODES.BUSY);
}
async function accept(state: Transcript, value: unknown) {
  idle(state);
  state.working = true;
  try {
    const block = parseSessionBlock(value);
    budget(state, block);
    bound(state, block);
    if (block.kind !== SESSION_BLOCK_KINDS.CHECKPOINT || block.terminal)
      return batchFail();
    const next = state.text + block.text;
    const outputBytes =
      state.outputBytes + new TextEncoder().encode(block.text).length;
    if (outputBytes > FREE_EXECUTION.outputBytes)
      return batchFail(SESSION_CODES.LIMIT);
    const verified = await state.verify(next, null);
    if (state.failed) return batchFail();
    const amount = checked(state, block, false, verified);
    const digest = await sessionBlockDigest(block);
    if (state.failed) return batchFail();
    state.pending = { digest, total: block.bill.cumulativeAtomic };
    state.text = next;
    state.outputBytes = outputBytes;
    state.charged = amount;
    state.outputTokens = verified.outputTokens;
    state.inputTokens = verified.inputTokens;
    return { block, digest };
  } catch (error) {
    state.failed = true;
    throw batchError(error);
  } finally {
    state.working = false;
  }
}
function acknowledge(state: Transcript, value: unknown) {
  try {
    if (state.working || !state.pending || state.ended || state.failed)
      return batchFail();
    const ack = parseSessionBlock(value);
    budget(state, ack);
    bound(state, ack);
    if (
      ack.kind !== SESSION_BLOCK_KINDS.ACK ||
      ack.blockDigest !== state.pending.digest ||
      ack.cumulativeAtomic !== state.pending.total
    )
      return batchFail(SESSION_CODES.BINDING);
    state.pending = undefined;
    if (!state.sealed) state.index++;
  } catch (error) {
    state.failed = true;
    throw batchError(error);
  }
}
async function acceptSealed(state: Transcript, value: unknown) {
  idle(state);
  state.working = true;
  try {
    const sealed = parseSessionBlock(value);
    budget(state, sealed);
    bound(state, sealed);
    if (sealed.kind !== SESSION_BLOCK_KINDS.SEALED) return batchFail();
    const verified = await state.claim(sealed.usage);
    if (state.failed) return batchFail();
    const amount = checked(state, sealed, true, verified);
    state.pending = {
      digest: sealed.blockDigest,
      total: sealed.bill.cumulativeAtomic,
    };
    state.sealed = sealed;
    state.charged = amount;
    state.outputTokens = verified.outputTokens;
    state.inputTokens = verified.inputTokens;
    return { block: sealed, digest: sealed.blockDigest };
  } catch (error) {
    state.failed = true;
    throw batchError(error);
  } finally {
    state.working = false;
  }
}
async function reveal(state: Transcript, value: unknown) {
  if (state.working) return batchFail(SESSION_CODES.BUSY);
  state.working = true;
  try {
    const sealed = state.sealed;
    if (!sealed || state.pending || state.ended || state.failed)
      return batchFail();
    const block = parseSessionBlock(value);
    budget(state, block);
    bound(state, block);
    if (block.kind !== SESSION_BLOCK_KINDS.CHECKPOINT || !block.terminal)
      return batchFail();
    const next = state.text + block.text;
    if (
      (await sessionBlockDigest(block)) !== sealed.blockDigest ||
      canonicalJson([block.usage, block.bill]) !==
        canonicalJson([sealed.usage, sealed.bill]) ||
      block.terminal.text !== next
    )
      return batchFail(SESSION_CODES.BINDING);
    const verified = await state.verify(next, block.terminal);
    if (state.failed) return batchFail();
    if (
      verified.inputTokens !== sealed.usage.inputTokens ||
      verified.outputTokens !== sealed.usage.outputTokens ||
      verified.cachedInputTokens !== sealed.usage.cachedInputTokens ||
      verified.chargedAtomic !== sealed.bill.chargedAtomic
    )
      return batchFail(SESSION_CODES.UNVERIFIED);
    state.text = next;
    state.sealed = undefined;
    state.ended = true;
    state.index++;
    return block;
  } catch (error) {
    state.failed = true;
    throw batchError(error);
  } finally {
    state.working = false;
  }
}
function finish(state: Transcript) {
  if (
    state.working ||
    state.pending ||
    state.sealed ||
    !state.ended ||
    state.failed
  ) {
    state.failed = true;
    return batchFail();
  }
}
export function createSessionBlockVerifier(options: SessionBlockVerification) {
  const state: Transcript = {
    binding: { ...options.binding },
    request: { ...options.request },
    base: BigInt(controlAtomic(options.baseAtomic)),
    channelTotal: options.channelTotal,
    deposit: BigInt(controlAtomic(options.depositAtomic)),
    maximum: BigInt(controlAtomic(options.request.maxAtomic)),
    maxTokens: controlInteger(
      options.maxTokens,
      1,
      BATCH_CHANNEL.maxOutputTokens,
    ),
    blockTargetTokens: controlInteger(
      options.blockTargetTokens,
      1,
      BATCH_CHANNEL.maxOutputTokens,
    ),
    verify: options.verify,
    claim: options.claim,
    text: '',
    index: 0,
    charged: 0n,
    outputTokens: 0,
    working: false,
    ended: false,
    failed: false,
    wireBytes: 0,
    outputBytes: 0,
  };
  if (
    state.binding.requestId !== state.request.requestId ||
    state.binding.requestDigest !== state.request.requestDigest ||
    state.base > state.deposit
  )
    return batchFail(SESSION_CODES.BINDING);
  return {
    accept: (value: unknown) => accept(state, value),
    acceptSealed: (value: unknown) => acceptSealed(state, value),
    reveal: (value: unknown) => reveal(state, value),
    acknowledge: (value: unknown) => acknowledge(state, value),
    finish: () => finish(state),
  };
}
