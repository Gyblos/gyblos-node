import { setTimeout as sleep } from 'node:timers/promises';

import {
  BATCH_SESSION_DEFAULTS,
  CHANNEL_RECHARGE,
} from '@gyblos/config/batch-session';
import type { Current, State } from '@gyblos/node/buyer-session';
import { BUYER_RECHARGE_DIAGNOSTICS } from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';
import { channelDeposit } from '@gyblos/node/session-accounting';
import type {
  ChannelRecharger,
  RechargeState,
} from '@gyblos/node/session-backend';
import {
  mayFreeIdleDeposits,
  replacementConfigured,
} from '@gyblos/node/session-policy';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  PaymentSessionError,
  SESSION_CODES,
  SESSION_STATES,
  SESSION_TOP_UP_STATUS,
  sessionFail,
  type SessionBuyerTopUp,
} from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';
import { createSessionTopUpClient } from '@gyblos/transport-iroh/batch-top-up-client';

function unspent<Remote extends BatchDestination>(opened: Current<Remote>) {
  const { cumulativeAtomic, reservedAtomic } = opened.financial.snapshot();
  return (
    BigInt(channelDeposit(opened.terms, opened.financial)) -
    BigInt(cumulativeAtomic) -
    BigInt(reservedAtomic)
  );
}

function live<Remote extends BatchDestination>(
  { options }: State<Remote>,
  { financial }: Current<Remote>,
) {
  const { state, channelId } = financial.snapshot();
  return (
    state === SESSION_STATES.OPEN &&
    !!channelId &&
    financial.topUp?.halted() !== true &&
    options.retired?.(channelId) !== true
  );
}

function rechargeable<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
) {
  const { policy, now } = state.options;
  const { financial, terms } = opened;
  return (
    replacementConfigured(policy) &&
    mayFreeIdleDeposits(policy) &&
    live(state, opened) &&
    financial.snapshot().cumulativeAtomic !== '0' &&
    now() + BATCH_SESSION_DEFAULTS.topUpMs < terms.expiresAt
  );
}

function limited<T>(work: Promise<T>, signal: AbortSignal, timeoutMs: number) {
  return bounded(
    work,
    AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  );
}

function quiet<Remote extends BatchDestination>({
  financial,
}: Current<Remote>) {
  return (
    !financial.topUp?.doubtful() && financial.snapshot().reservedAtomic === '0'
  );
}

async function untilQuiet<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  signal: AbortSignal,
) {
  while (!quiet(opened)) {
    if (!state.active) return sessionFail(SESSION_CODES.UNVERIFIED);
    await sleep(CHANNEL_RECHARGE.quietPollMs, undefined, { signal });
  }
}

function sellerClient<Remote extends BatchDestination>(
  { options: { endpoint, destination, transport } }: State<Remote>,
  { terms }: Current<Remote>,
) {
  return createSessionTopUpClient(
    endpoint,
    destination(terms),
    terms.sellerNodeId,
    transport,
  );
}

async function contact(
  client: ReturnType<typeof sellerClient>,
  signal: AbortSignal,
  request?: SessionTopUp,
) {
  try {
    await limited(client.connect(), signal, BATCH_SESSION_DEFAULTS.operationMs);
    if (!request) return true;
    const total = BigInt(request.depositAtomic) + BigInt(request.amountAtomic);
    const reply = await limited(
      client.topUp(request),
      signal,
      BATCH_SESSION_DEFAULTS.topUpMs,
    );
    return reply === String(total) || sessionFail(SESSION_CODES.UNVERIFIED);
  } finally {
    client.close();
  }
}

async function signed<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  topUp: SessionBuyerTopUp,
  minimumAtomic: bigint,
  signal: AbortSignal,
): Promise<SessionTopUp | undefined> {
  const { financial, terms } = opened;
  const fund = (await state.backend)?.topUp;
  await untilQuiet(state, opened, signal);
  const target = BigInt(state.options.policy.depositAtomic) - unspent(opened);
  if (target < minimumAtomic || !fund || !rechargeable(state, opened))
    return undefined;
  const limit = AbortSignal.any([
    signal,
    AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs),
  ]);
  try {
    const sign = await bounded(topUp.prepare(limit), limit);
    return await fund(
      terms,
      {
        channelId: financial.snapshot().channelId,
        targetAtomic: String(target),
        minimumAtomic,
      },
      async (amountAtomic) => {
        if (!quiet(opened)) return sessionFail(SESSION_CODES.BUSY);
        return sign(amountAtomic);
      },
      limit,
    );
  } catch (error) {
    const interrupted =
      error instanceof PaymentSessionError && error.code === SESSION_CODES.BUSY;
    if (topUp.pending() || (!interrupted && quiet(opened))) throw error;
  }
  await sleep(CHANNEL_RECHARGE.quietPollMs, undefined, { signal });
  return signed(state, opened, topUp, minimumAtomic, signal);
}

async function send<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  topUp: SessionBuyerTopUp,
  minimumAtomic: bigint,
  signal: AbortSignal,
) {
  await contact(sellerClient(state, opened), signal);
  const request = await signed(state, opened, topUp, minimumAtomic, signal);
  return !!request && contact(sellerClient(state, opened), signal, request);
}

async function settle(
  topUp: SessionBuyerTopUp,
  acknowledged: boolean,
  signal: AbortSignal,
) {
  const { UNKNOWN } = SESSION_TOP_UP_STATUS;
  const limit = AbortSignal.any([
    signal,
    AbortSignal.timeout(CHANNEL_RECHARGE.settleMs),
  ]);
  for (;;) {
    const status = await bounded(
      topUp.settle(acknowledged, limit),
      limit,
    ).catch(() => UNKNOWN);
    signal.throwIfAborted();
    if (status !== UNKNOWN || limit.aborted) return status;
    await sleep(BATCH_SESSION_DEFAULTS.openingConfirmPollMs, undefined, {
      signal,
    });
  }
}

function paused<Remote extends BatchDestination>(
  { recharge: current, options }: State<Remote>,
  { financial }: Current<Remote>,
) {
  return (
    current?.paused?.channelId === financial.snapshot().channelId &&
    options.now() < current.paused.until
  );
}

function mayRecharge<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
) {
  const { topUp } = opened.financial;
  return (
    topUp !== undefined &&
    !paused(state, opened) &&
    (topUp.pending() ? live(state, opened) : rechargeable(state, opened))
  );
}

function pause<Remote extends BatchDestination>(
  state: State<Remote>,
  { financial }: Current<Remote>,
) {
  const { channelId } = financial.snapshot();
  const until = state.options.now() + CHANNEL_RECHARGE.pauseMs;
  state.recharge = { ...state.recharge, paused: { channelId, until } };
}

function report<Remote extends BatchDestination>(
  { options }: State<Remote>,
  phase: keyof typeof BUYER_RECHARGE_DIAGNOSTICS.phases,
  code: keyof typeof BUYER_RECHARGE_DIAGNOSTICS.codes,
) {
  const { component, operation, phases, codes } = BUYER_RECHARGE_DIAGNOSTICS;
  createDiagnostics({
    component,
    operation,
    phases: Object.values(phases),
    codes: Object.values(codes),
    sink: options.diagnostics,
  })
    .start()
    .report({ phase: phases[phase], code: codes[code] });
}

async function resend<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  topUp: SessionBuyerTopUp,
  signal: AbortSignal,
) {
  await untilQuiet(state, opened, signal);
  const request = topUp.pending();
  const allowed = topUp.landed()
    ? live(state, opened)
    : rechargeable(state, opened);
  if (!request || !allowed) return false;
  return contact(sellerClient(state, opened), signal, request);
}

async function runRecharge<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  topUp: SessionBuyerTopUp,
  minimumAtomic: bigint,
  signal: AbortSignal,
  refused: () => void,
) {
  const attempt = (work: Promise<boolean>) =>
    work.catch(() => {
      pause(state, opened);
      if (!signal.aborted) report(state, 'SEND', 'FAILED');
      return undefined;
    });
  const first = await attempt(
    topUp.pending()
      ? resend(state, opened, topUp, signal)
      : send(state, opened, topUp, minimumAtomic, signal),
  );
  if (first === undefined) refused();
  const status = await settle(topUp, first === true, signal);
  if (status === SESSION_TOP_UP_STATUS.UNKNOWN)
    return report(state, 'SETTLE', 'UNSETTLED');
  if (status !== SESSION_TOP_UP_STATUS.LANDED) return;
  const telling = attempt(resend(state, opened, topUp, signal)).then(
    async (told) => {
      if (told) await topUp.settle(true, signal);
    },
  );
  if (state.recharge?.running) state.recharge.running.telling = telling;
  await telling;
}

function recharge<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  minimumAtomic: bigint,
) {
  if (state.recharge?.running) return state.recharge.running;
  const { topUp } = opened.financial;
  if (!topUp || !mayRecharge(state, opened)) return undefined;
  const stopped = new AbortController();
  let answer: () => void = () => undefined;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const ended = runRecharge(
    state,
    opened,
    topUp,
    minimumAtomic,
    AbortSignal.any([state.lifetime.signal, stopped.signal]),
    answer,
  )
    .catch(() => undefined)
    .finally(() => {
      state.recharge = { paused: state.recharge?.paused };
      answer();
    });
  const running: RechargeState['running'] = {
    answered,
    ended,
    stop: () => stopped.abort(),
  };
  state.recharge = { ...state.recharge, running };
  return running;
}

function rechargeAfterAnswer<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  { offer }: SignedOfferV2,
) {
  const share =
    BigInt(state.options.policy.depositAtomic) / CHANNEL_RECHARGE.minimumShare;
  const least = BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic);
  if (
    opened.financial.topUp?.pending() ||
    unspent(opened) < BigInt(offer.maxAtomic)
  )
    recharge(state, opened, share > least ? share : least);
}

async function rechargeForQuestion<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  { offer }: SignedOfferV2,
  signal: AbortSignal,
  start: <T>(work: () => Promise<T>) => Promise<T>,
) {
  const missing = () => BigInt(offer.maxAtomic) - unspent(opened);
  const least = BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic);
  const { now } = state.options;
  let waitUntil: number | undefined;
  const settled = (
    running: NonNullable<RechargeState['running']>,
    work: Promise<void>,
  ) => {
    waitUntil = running.waitUntil ??=
      waitUntil ?? now() + CHANNEL_RECHARGE.questionWaitMs;
    return limited(work, signal, Math.max(0, waitUntil - now()))
      .catch(() => signal.throwIfAborted())
      .finally(() => state.options.onWaited?.(offer.requestId));
  };
  if (!quiet(opened)) return;
  const before = state.recharge?.running;
  if (missing() > 0n && before?.telling) await settled(before, before.telling);
  for (let attempt = 0; attempt < CHANNEL_RECHARGE.attempts; attempt++) {
    const short = missing();
    if (short <= 0n) return;
    if (!state.recharge?.running && !mayRecharge(state, opened)) return;
    const running = await start(async () =>
      recharge(state, opened, short > least ? short : least),
    );
    if (!running) return;
    await settled(running, running.answered);
  }
}

async function stopRecharge<Remote extends BatchDestination>(
  state: State<Remote>,
) {
  const running = state.recharge?.running;
  running?.stop();
  await running?.ended;
}

export const channelRecharger: ChannelRecharger = {
  supportsWindow: true,
  afterAnswer: rechargeAfterAnswer,
  forQuestion: rechargeForQuestion,
  stop: stopRecharge,
};
