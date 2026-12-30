// Checkpoints wrap the common generation lifecycle. Only certified prefixes become payable; no engine retry.
import { randomBytes } from 'node:crypto';

import { generationDeadlineMs, TIMEOUTS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { recountSessionInput } from '@gyblos/core/session-input';
import {
  BATCH_CHANNEL,
  batchError,
  batchFail,
  batchRequestMs,
  type BatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import type { ExecutionResult } from '@gyblos/protocol/free-execution';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  SESSION_CODES,
  type SessionBill,
  type SessionRequest,
  type SessionSeller,
} from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockDigest,
  sessionBlockRequestDigest,
  type SessionBlockIntent,
  type SessionBlockSeller,
  type SessionCheckpoint,
} from '@gyblos/protocol/session-blocks';
import type { BatchBlockExchange } from '@gyblos/transport-iroh/batch-server';

import { blockCharge } from './batch-block-charge';
import { isBlockSeller } from './batch-block-ports';
import { writeBlock } from './batch-block-writer';
import { checkBatchOfferTime } from './batch-generation';
import { receiptIntervalsFor } from './batch-receipt-intervals';
import type { SellerBatchSessionOptions } from './batch-seller';
import {
  SELLER_CHANNEL_DIAGNOSTICS as CHANNEL,
  SELLER_UNBILLED_RELEASE_FAILED,
} from './constants';
import { sellerStep } from './seller-channel-diagnostics';
import type { LiveSellerOffer } from './seller-offer-set';

interface BlockOutput {
  started: number;
  deadline: number;
  request: BatchExecutionRequest;
  pending: SessionRequest;
  session: SessionBlockSeller;
  peer: string;
  exchange: BatchBlockExchange;
  halt?: AbortSignal;
  stablePrefix: NonNullable<LiveSellerOffer['meter']['stablePrefix']>;
  check: () => void;
  firstTarget: number;
  target: number;
  inputTokens: number;
  base: bigint;
  receipt?: ReturnType<typeof receiptIntervalsFor>;
  accepted?: (bill: SessionBill) => void;
  acknowledged?: () => void;
  text: string;
  delivered: number;
  approvedTokens: number;
  granted?: boolean;
  index: number;
}
function blockBill(state: BlockOutput, amount: string): SessionBill {
  return {
    ...state.pending,
    chargedAtomic: amount,
    cumulativeAtomic: String(state.base + BigInt(amount)),
  };
}
function reserveBlock(state: BlockOutput, value: SessionRequest, peer: string) {
  const { session } = state;
  const start = async () => {
    state.check();
    const grant = await session.reserveBlocks(value, peer);
    if (!grant.fresh) return batchFail(SESSION_CODES.BINDING);
    state.granted = true;
  };
  return sellerStep(CHANNEL.writerPhase, () =>
    session.blockWindow ? writeBlock(session, start) : start(),
  );
}
async function sendBlock(
  deadline: number,
  ...args: Parameters<typeof deliverCheckpoint>
) {
  const [state] = args;
  const session = state.session;
  if (!session.blockWindow) return deliverCheckpoint(...args);
  return writeBlock(
    session,
    async (release) => {
      state.acknowledged = release;
      state.base =
        BigInt(session.snapshot().cumulativeAtomic) -
        BigInt(
          blockCharge(
            state.request,
            {
              inputTokens: state.inputTokens,
              outputTokens: state.approvedTokens,
            },
            false,
          ),
        );
      return deliverCheckpoint(...args);
    },
    { first: state.index === 0, deadline },
  );
}
async function deliverCheckpoint(
  state: BlockOutput,
  end: number,
  outputTokens: number,
  terminal: ExecutionResult | null,
  guard: () => void,
) {
  const check = () => {
    state.check();
    guard();
  };
  check();
  const counts = { inputTokens: state.inputTokens, outputTokens };
  const usage = terminal?.usage ?? counts;
  const frame: SessionCheckpoint = {
    version: SESSION_BLOCKS.version,
    kind: SESSION_BLOCK_KINDS.CHECKPOINT,
    channelId: state.request.channelId,
    requestId: state.pending.requestId,
    requestDigest: state.pending.requestDigest,
    index: state.index,
    text: state.text.slice(state.delivered, end),
    usage,
    bill: blockBill(
      state,
      blockCharge(state.request, usage, terminal !== null),
    ),
    terminal,
    salt: terminal
      ? randomBytes(SESSION_BLOCKS.saltBytes).toString('hex')
      : null,
  };
  const intent: SessionBlockIntent = {
    index: state.index,
    digest: await sessionBlockDigest(frame),
    usage: counts,
    bill: frame.bill,
    terminal: terminal !== null,
  };
  check();
  await sellerStep(CHANNEL.writerPhase, () => state.session.checkpoint(intent));
  check();
  await sellerStep(CHANNEL.streamPhase, () =>
    state.exchange(
      frame,
      async (voucher) => {
        check();
        await sellerStep(CHANNEL.writerPhase, () =>
          state.session.acceptBlock(intent, voucher, state.peer),
        );
        state.receipt?.accept(intent);
        state.accepted?.(intent.bill);
        if (!terminal) check();
      },
      state.acknowledged,
    ),
  );
  if (!terminal) check();
  state.delivered = end;
  state.approvedTokens = outputTokens;
  state.index++;
  return frame.bill;
}
async function deliverBlockDelta(
  state: BlockOutput,
  text: string,
  guard: () => void,
) {
  state.check();
  guard();
  state.text += text;
  while (!state.halt?.aborted) {
    const next =
      state.index === 0
        ? state.firstTarget
        : state.approvedTokens + state.target;
    const prefix = state.stablePrefix(state.text, next);
    if (prefix.tokens < next) break;
    if (
      prefix.characters < state.delivered ||
      state.text[prefix.characters] !== ' ' ||
      prefix.tokens > state.request.input.maxTokens
    )
      return batchFail(SESSION_CODES.UNVERIFIED);
    const budget = generationDeadlineMs(
      TIMEOUTS.generation,
      state.request.input.maxTokens,
      state.inputTokens,
    );
    const priority = Math.min(state.deadline, state.started + budget);
    const end = prefix.characters + 1;
    await sendBlock(priority, state, end, prefix.tokens, null, guard);
  }
}
const deliveredText = (state: BlockOutput) =>
  state.text.slice(0, state.delivered);
async function completeBlocks(state: BlockOutput, value: ExecutionResult) {
  state.check();
  if (state.halt?.aborted && value.text === deliveredText(state))
    state.text = value.text;
  if (
    value.text !== state.text ||
    value.usage.inputTokens !== state.inputTokens ||
    value.usage.outputTokens < state.approvedTokens
  )
    return batchFail(SESSION_CODES.UNVERIFIED);
  const prefix = state.stablePrefix(state.text);
  if (
    value.usage.outputTokens - state.approvedTokens >
      SESSION_BLOCKS.unstableTailTokens &&
    prefix.characters >= state.delivered &&
    state.text[prefix.characters] === ' ' &&
    prefix.tokens > state.approvedTokens
  )
    await sendBlock(
      state.deadline,
      state,
      prefix.characters + 1,
      prefix.tokens,
      null,
      state.check,
    );
  const bill = await sendBlock(
    state.deadline,
    state,
    state.text.length,
    value.usage.outputTokens,
    value,
    state.check,
  );
  return { value, bill };
}
function checkpointTargets(session: SessionBlockSeller, override?: number) {
  const target = override ?? BATCH_SESSION_DEFAULTS.blockTargetTokens;
  if (
    !Number.isSafeInteger(target) ||
    target < 1 ||
    target > BATCH_CHANNEL.maxOutputTokens
  )
    return batchFail(SESSION_CODES.LIMIT);
  return {
    firstTarget:
      override === undefined &&
      session.blockWindow &&
      session.blockWindow > 1 &&
      session.blockWindow <= BATCH_SESSION_DEFAULTS.earlyBlockMaxInFlight
        ? BATCH_SESSION_DEFAULTS.firstWindowBlockTargetTokens
        : target,
    target,
  };
}
function blockTiming(
  request: BatchExecutionRequest,
  options: SellerBatchSessionOptions,
) {
  const started = options.now();
  const deadline = Math.min(
    started + batchRequestMs(request.input),
    options.terms.expiresAt - BATCH_SESSION_DEFAULTS.operationMs,
  );
  return { started, deadline };
}
export async function createSellerBlockPlan(
  request: BatchExecutionRequest,
  options: SellerBatchSessionOptions,
  live: LiveSellerOffer,
  peer: string,
  signal: AbortSignal,
  exchange: BatchBlockExchange,
  halt?: AbortSignal,
  accepted?: (bill: SessionBill) => void,
) {
  const session = options.session;
  const statelessPrefix = live.meter.stablePrefix;
  if (!isBlockSeller(session) || !statelessPrefix)
    return batchFail(SESSION_CODES.UNAVAILABLE);
  const tracker = live.meter.stablePrefixTracker?.();
  const stablePrefix: NonNullable<LiveSellerOffer['meter']['stablePrefix']> =
    tracker
      ? (text, targetTokens) => tracker.stablePrefix(text, targetTokens)
      : statelessPrefix;
  const targets = checkpointTargets(session, options.blockTargetTokens);
  const timing = blockTiming(request, options);
  const pending = {
    requestId: request.requestId,
    requestDigest: await sessionBlockRequestDigest(request),
    maxAtomic: request.quote.offer.maxAtomic,
  };
  const { quote, input } = request;
  const recounted = await recountSessionInput(quote, input, live.meter, peer);
  const state: BlockOutput = {
    ...timing,
    receipt: options.receipts ? receiptIntervalsFor(pending) : undefined,
    request,
    pending,
    session,
    peer,
    exchange,
    accepted,
    halt,
    stablePrefix,
    ...targets,
    inputTokens: recounted.inputTokens,
    base: BigInt(session.snapshot().cumulativeAtomic),
    text: '',
    delivered: 0,
    approvedTokens: 0,
    index: 0,
    check() {
      signal.throwIfAborted();
      const now = options.now();
      if (now >= state.deadline) return batchFail(PAID_EXECUTION_CODES.TIMEOUT);
      if (session.blockWindow && !state.granted)
        checkBatchOfferTime(request.quote.offer, now);
    },
  };
  const adapted: SessionSeller = {
    ...session,
    reserve: (value, peerId) => reserveBlock(state, value, peerId),
    // This lifecycle result is neither persisted nor sent: each signed checkpoint owns its durable bill.
    finish: async (_id, amount) => blockBill(state, amount),
  };
  return {
    pending,
    recounted,
    session: adapted,
    receipt: state.receipt,
    delta: (text: string, guard: () => void) =>
      deliverBlockDelta(state, text, guard),
    delivered: () => ({ text: deliveredText(state) }),
    complete: (value: ExecutionResult) => completeBlocks(state, value),
    granted: () => !!state.granted,
    release: () =>
      !session.blockWindow || state.granted
        ? sellerStep(CHANNEL.writerPhase, () =>
            session.releaseBlocks(pending.requestId),
          )
        : undefined,
  };
}
const UNBILLED: readonly string[] = [
  PAID_EXECUTION_CODES.ENGINE,
  PAID_EXECUTION_CODES.UNSUPPORTED,
  SESSION_CODES.REQUEST_DECLINED,
];
export async function releaseFailed(
  session: SessionSeller,
  requestId: string | undefined,
  signal: AbortSignal,
  error: unknown,
  plan?: Awaited<ReturnType<typeof createSellerBlockPlan>>,
) {
  const code = batchError(error).code;
  const window = plan && isBlockSeller(session) && session.blockWindow;
  const unbilled = window
    ? plan.granted() &&
      (signal.aborted ||
        UNBILLED.includes(code) ||
        code === PAID_EXECUTION_CODES.TIMEOUT ||
        code === PAID_EXECUTION_CODES.CANCELLED)
    : !signal.aborted && UNBILLED.includes(code);
  if (requestId && unbilled)
    await session.releaseUnbilled?.(requestId).catch(() => {
      if (error && typeof error === 'object' && Object.isExtensible(error))
        Object.defineProperty(error, SELLER_UNBILLED_RELEASE_FAILED, {
          value: true,
        });
    });
}

export function sellerSnapshot(
  session: SessionSeller,
  absentRequestId?: string,
) {
  if (absentRequestId) {
    const absent =
      isBlockSeller(session) &&
      session.blockWindow &&
      session.absentRequest?.(absentRequestId);
    if (!absent) return batchFail(SESSION_CODES.UNVERIFIED);
    return { snapshot: session.snapshot(), absentRequestId, ...absent };
  }
  return { snapshot: session.snapshot() };
}
