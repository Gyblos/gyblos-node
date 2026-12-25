import { setTimeout as sleep } from 'node:timers/promises';

import {
  BATCH_SESSION_DEFAULTS,
  CHANNEL_RECHARGE,
} from '@gyblos/config/batch-session';
import type { Current, State } from '@gyblos/node/buyer-session';
import { BUYER_RECHARGE_DIAGNOSTICS } from '@gyblos/node/constants';
import { bounded } from '@gyblos/node/operation';
import { channelDeposit } from '@gyblos/node/session-accounting';
import type { ChannelRecharger } from '@gyblos/node/session-backend';
import {
  mayFreeIdleDeposits as mayMoveDeposits,
  replacementConfigured,
} from '@gyblos/node/session-policy';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  SESSION_CODES,
  SESSION_STATES,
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

function rechargeable<Remote extends BatchDestination>(
  { options }: State<Remote>,
  { financial, terms }: Current<Remote>,
) {
  const { policy, now } = options;
  const { state, channelId, cumulativeAtomic } = financial.snapshot();
  return (
    replacementConfigured(policy) &&
    mayMoveDeposits(policy) &&
    state === SESSION_STATES.OPEN &&
    !!channelId &&
    options.retired?.(channelId) !== true &&
    cumulativeAtomic !== '0' &&
    now() + BATCH_SESSION_DEFAULTS.topUpMs < terms.expiresAt
  );
}

function limited<T>(work: Promise<T>, signal: AbortSignal, timeoutMs: number) {
  return bounded(
    work,
    AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  );
}

async function withSeller<Remote extends BatchDestination, T>(
  state: State<Remote>,
  { financial, terms }: Current<Remote>,
  signal: AbortSignal,
  run: (
    tell: (request: SessionTopUp) => Promise<string>,
    checkDoubt: () => void,
  ) => Promise<T>,
) {
  const { endpoint, destination, transport } = state.options;
  const client = createSessionTopUpClient(
    endpoint,
    destination(terms),
    terms.sellerNodeId,
    transport,
  );
  const checkDoubt = () => {
    if (!state.active && financial.snapshot().reservedAtomic !== '0')
      sessionFail(SESSION_CODES.UNVERIFIED);
  };
  try {
    checkDoubt();
    await limited(client.connect(), signal, BATCH_SESSION_DEFAULTS.operationMs);
    return await run(
      (request) =>
        limited(client.topUp(request), signal, BATCH_SESSION_DEFAULTS.topUpMs),
      checkDoubt,
    );
  } finally {
    client.close();
  }
}

async function send<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  topUp: SessionBuyerTopUp,
  minimumAtomic: bigint,
  signal: AbortSignal,
) {
  const { financial, terms } = opened;
  const target = BigInt(state.options.policy.depositAtomic) - unspent(opened);
  const backend = await state.backend;
  const fund = backend?.topUp;
  if (target < minimumAtomic || !fund) return;
  await withSeller(state, opened, signal, async (tell, checkDoubt) => {
    const limit = AbortSignal.any([
      signal,
      AbortSignal.timeout(BATCH_SESSION_DEFAULTS.operationMs),
    ]);
    const sign = await bounded(topUp.prepare(limit), limit);
    const request = await fund(
      terms,
      {
        channelId: financial.snapshot().channelId,
        targetAtomic: String(target),
        minimumAtomic,
      },
      async (amountAtomic) => {
        checkDoubt();
        return sign(amountAtomic);
      },
      limit,
    );
    if (request) await tell(request);
  });
}

async function settle(topUp: SessionBuyerTopUp, signal: AbortSignal) {
  const limit = AbortSignal.any([
    signal,
    AbortSignal.timeout(CHANNEL_RECHARGE.settleMs),
  ]);
  while (topUp.pending()) {
    const settled = await bounded(topUp.settle(limit), limit).catch(
      () => false,
    );
    signal.throwIfAborted();
    if (settled || limit.aborted) return;
    await sleep(BATCH_SESSION_DEFAULTS.openingConfirmPollMs, undefined, {
      signal,
    });
  }
}

function mayRecharge<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
) {
  const { topUp } = opened.financial;
  return (
    topUp !== undefined &&
    (topUp.pending() !== undefined ||
      (rechargeable(state, opened) &&
        state.options.now() >= (state.recharge?.pausedUntil ?? 0)))
  );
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

async function runRecharge<Remote extends BatchDestination>(
  state: State<Remote>,
  opened: Current<Remote>,
  topUp: SessionBuyerTopUp,
  minimumAtomic: bigint,
  signal: AbortSignal,
  refused: () => void,
) {
  const tell = async (request: SessionTopUp) => {
    if (rechargeable(state, opened))
      await withSeller(state, opened, signal, (ask) => ask(request));
  };
  const before = topUp.pending();
  let told = true;
  try {
    if (before) await tell(before);
    else await send(state, opened, topUp, minimumAtomic, signal);
  } catch {
    told = false;
    state.recharge = {
      ...state.recharge,
      pausedUntil: state.options.now() + CHANNEL_RECHARGE.pauseMs,
    };
    refused();
    if (!signal.aborted) report(state, 'SEND', 'FAILED');
  }
  const request = topUp.pending();
  await settle(topUp, signal);
  if (topUp.pending()) return report(state, 'SETTLE', 'UNSETTLED');
  const deposit = channelDeposit(opened.terms, opened.financial);
  if (told || !request || deposit === request.depositAtomic) return;
  const telling = tell(request);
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
      state.recharge = { ...state.recharge, running: undefined };
      answer();
    });
  const running = { answered, ended, stop: () => stopped.abort() };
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
  const limit = AbortSignal.any([
    signal,
    AbortSignal.timeout(CHANNEL_RECHARGE.questionWaitMs),
  ]);
  const settled = (work: Promise<void>) =>
    bounded(work, limit).catch(() => signal.throwIfAborted());
  const telling = state.recharge?.running?.telling;
  if (telling) await settled(telling);
  const least = BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic);
  for (let attempt = 0; attempt < CHANNEL_RECHARGE.attempts; attempt++) {
    const missing = BigInt(offer.maxAtomic) - unspent(opened);
    if (missing <= 0n) return;
    if (!state.recharge?.running && !mayRecharge(state, opened)) return;
    const running = await start(async () =>
      recharge(state, opened, missing > least ? missing : least),
    );
    if (!running) return;
    await settled(running.answered);
  }
}

async function stopRecharge<Remote extends BatchDestination>(
  state: State<Remote>,
) {
  state.recharge?.running?.stop();
  await state.recharge?.running?.ended;
}

export const channelRecharger: ChannelRecharger = {
  afterAnswer: rechargeAfterAnswer,
  forQuestion: rechargeForQuestion,
  stop: stopRecharge,
};
