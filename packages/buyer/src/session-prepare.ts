import { UnopenedQuoteError } from '@gyblos/node/batch-buyer';
import { isFreePrices } from '@gyblos/node/buyer-quote-execution';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import type { PoolQuestion } from '@gyblos/node/idle-deposit-release';
import { bounded } from '@gyblos/node/operation';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { CONTROL_METERING_MODES, P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
} from '@gyblos/runtime/diagnostics';

import { chatErrorMessage, chatErrorView } from './chat-errors';
import {
  guardConfirmedListing,
  listingGuardFor,
  recheckListing,
  type ListingGuard,
} from './confirmed-listing';
import { FREE_BUYER_CODES } from './constants';
import { errorDiagnostic } from './diagnostics';
import { FreeBuyerError } from './free-chat-error';
import { selectWinner } from './free-selection';
import type { BuyerExecutionFactory } from './free-startup';
import { recordChosenListing } from './listing-record';
import { listingRenewal } from './listing-renewal';
import { routedRequest } from './model-routes';
import { BUYER_CHANNEL_PREPARATION_DIAGNOSTICS } from './preparation-constants';
import { automaticPoolRoute } from './quote-selection';
import { UNOPENED_QUOTE_RETRIES } from './requote-constants';
import { classifyPaidError } from './session-errors';
import type { makeManager, SessionState } from './session-manager';
import {
  checkPaidSellerRequest,
  type BuyerStartupOptions,
} from './session-requirements';
import * as retiring from './session-retirement';
import {
  choiceLimits,
  prepareChosenSeller,
  verifyChosenOffer,
} from './session-seller-choice';

type Context = Parameters<BuyerExecutionFactory>[0];
interface PaidTerms {
  request: Parameters<typeof checkPaidSellerRequest>[0];
  role: Parameters<typeof checkPaidSellerRequest>[1];
}

export function preparationReason(error: unknown) {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? error.code
      : undefined;
  return (
    BUYER_CHANNEL_PREPARATION_DIAGNOSTICS.codes.find(
      (known) => known === code,
    ) ?? errorDiagnostic(error)
  );
}

export function preparationRefusal(error: unknown) {
  const view = chatErrorView(error, classifyPaidError);
  if (view.code === FREE_BUYER_CODES.INTERNAL) return preparationReason(error);
  const message = chatErrorMessage(view);
  return message === view.code ? message : `${view.code}. ${message}`;
}

interface ChannelTarget {
  nodeId: string;
  choice?: BuyerSellerChoice;
}
export async function prepareSellerChannel(
  context: Context,
  options: BuyerStartupOptions,
  manager: ReturnType<typeof makeManager>,
  state: SessionState,
  target: ChannelTarget,
  signal: AbortSignal,
) {
  const asking = new AbortController();
  const question = { ended: asking.signal, limited: false };
  const asked = { ...target, question };
  try {
    for (let retries = UNOPENED_QUOTE_RETRIES; ; retries--)
      try {
        return await prepareQuotedChannel(
          context,
          options,
          manager,
          state,
          asked,
          signal,
        );
      } catch (error) {
        if (retries === 0 || !(error instanceof UnopenedQuoteError))
          throw error;
      }
  } finally {
    asking.abort();
  }
}

async function prepareQuotedChannel(
  context: Context,
  options: BuyerStartupOptions,
  manager: ReturnType<typeof makeManager>,
  state: SessionState,
  target: ChannelTarget & { question: PoolQuestion },
  signal: AbortSignal,
) {
  const { prepared, endpoint, relayOnly, role, sessionAccess } = context;
  const check = sessionAccess ? () => sessionAccess.check() : undefined;
  if (check && !(await check()))
    throw new FreeBuyerError(FREE_BUYER_CODES.CANCELLED);
  if (role.role !== P2P_ROLES.BUYER) return sessionFail(SESSION_CODES.BINDING);
  if (await sessionAccess?.welcome?.required()) return;
  const { choice, question } = target;
  const chosen = choice ? prepareChosenSeller(prepared, choice) : undefined;
  const request = routedRequest(
    prepared.config.request,
    choice && {
      selection: {
        modelId: choice.modelId,
        variant: choice.variant,
        quantization: choice.quantization,
      },
      maxTokens: prepared.config.request.maxTokens,
    },
  );
  const route = {
    pinnedNodeId: target.nodeId,
    question: {
      maxTokens: Math.min(
        request.maxTokens,
        BATCH_CHANNEL.standardOutputTokens,
      ),
      inputTokens: async () => 0,
    },
  };
  const guard = listingGuardFor(
    options,
    target.nodeId,
    prepared.config.request.maxAtomic,
    choice,
  );
  const renewal = listingRenewal();
  const winner = await renewal.run(signal, async () => {
    const won = await selectWinner(
      chosen?.prepared ?? prepared,
      {
        endpoint,
        channelWidth: manager.channelWidth,
        buyer: role.buyer,
        relayOnly,
        promoCode: prepared.config.promoCode,
        onSellerFailure: options.noteSellerFailure,
        renewal,
      },
      new Set(retiring.stoppedSellers(state)),
      signal,
      {
        ...request,
        priceCeilings: choice
          ? choiceLimits(options, choice, request, request)
          : request.priceCeilings,
      },
      choice ? route : automaticPoolRoute(prepared.config, route),
    );
    if (choice) verifyChosenOffer(choice, won);
    return guard ? guardConfirmedListing(guard, won) : won;
  });
  return prepareWinner(
    manager,
    state,
    { ...(chosen?.attach(winner) ?? winner), question },
    { request: prepared.config.request, role },
    signal,
    check,
    guard,
  );
}

export async function prepareWinner(
  manager: Pick<
    ReturnType<typeof makeManager>,
    'checkChannel' | 'prepare' | 'preparePaidChat'
  >,
  state: SessionState,
  winner: Parameters<SessionState['selections']['set']>[1],
  { request, role }: PaidTerms,
  signal: AbortSignal,
  checkSession?: () => Promise<boolean>,
  guard?: ListingGuard,
) {
  if (request.maxAtomic === '0') return sessionFail(SESSION_CODES.LIMIT);
  const paid = !isFreePrices(winner.quote.offer.prices);
  if (paid) checkPaidSellerRequest(request, role, winner.quote);
  const stopped = () => {
    if (retiring.stoppedSellers(state).includes(winner.nodeId))
      throw new retiring.RetiredSellerChannel(winner.nodeId);
  };
  stopped();
  if (
    paid &&
    winner.quote.offer.meteringMode === CONTROL_METERING_MODES.RECOUNTED
  )
    await bounded(
      manager.preparePaidChat(winner.quote.offer.selection.modelId),
      signal,
    );
  await manager.checkChannel(winner.quote, signal, undefined, false, false);
  if (checkSession && !(await checkSession()))
    throw new FreeBuyerError(FREE_BUYER_CODES.CANCELLED);
  if (paid && guard) await recheckListing(guard, winner);
  signal.throwIfAborted();
  stopped();
  const id = winner.quote.offer.requestId;
  if (state.selections.has(id)) return sessionFail(SESSION_CODES.BINDING);
  state.selections.set(id, winner);
  try {
    return await manager.prepare(winner.quote, signal);
  } finally {
    state.selections.delete(id);
  }
}

function ownerChannelActions(
  manager: ReturnType<typeof makeManager>,
  options: BuyerStartupOptions,
  run: (target: ChannelTarget) => void,
) {
  const closing = new Map<string, Promise<boolean>>();
  const choosing = new Map<string, Set<AbortSignal>>();
  return {
    async closeChannel(nodeId: string, signal: AbortSignal) {
      if (closing.has(nodeId) || choosing.has(nodeId))
        return sessionFail(SESSION_CODES.BUSY);
      const close = manager.closeChannel(nodeId, signal);
      closing.set(
        nodeId,
        close.then(
          ({ settlement }) =>
            settlement?.refundedAtomic != null && !settlement.refundLost,
          () => false,
        ),
      );
      try {
        return await close;
      } finally {
        closing.delete(nodeId);
      }
    },
    prepareChannel(choice: BuyerSellerChoice) {
      if (!closing.has(choice.nodeId)) run({ nodeId: choice.nodeId, choice });
    },
    beginChoice(choice: BuyerSellerChoice, ended: AbortSignal) {
      const { nodeId } = choice;
      const pending = closing.get(nodeId);
      const questions = choosing.get(nodeId) ?? new Set<AbortSignal>();
      choosing.set(nodeId, questions);
      questions.add(ended);
      ended.addEventListener(
        'abort',
        () => {
          questions.delete(ended);
          if (!questions.size) choosing.delete(nodeId);
        },
        { once: true },
      );
      return async (signal: AbortSignal) => {
        if (pending && !(await bounded(pending, signal)))
          throw new UnsentSellerChoiceError(SESSION_CODES.UNVERIFIED, nodeId);
        await manager.prepareChoice(signal, choice.modelId);
        recordChosenListing(options.recordListing, choice);
      };
    },
  };
}

export function startChannelPreparation(
  context: Context,
  options: BuyerStartupOptions,
  manager: ReturnType<typeof makeManager>,
  state: SessionState,
) {
  const lifetime = new AbortController();
  const { component, operation, phases, codes } =
    BUYER_CHANNEL_PREPARATION_DIAGNOSTICS;
  const diagnostics = createDiagnostics({
    component,
    operation,
    phases: Object.values(phases),
    codes,
    level: DIAGNOSTIC_LEVELS.WARN,
    sink: context.diagnostics,
  });
  const run = (target: ChannelTarget) => {
    const { signal } = lifetime;
    const prepare = () =>
      prepareSellerChannel(context, options, manager, state, target, signal);
    void (options.explainRefusal?.(prepare, signal) ?? prepare()).catch(
      (error: unknown) => {
        if (lifetime.signal.aborted) return;
        const code = preparationReason(error);
        diagnostics.start().report({
          phase: phases.PREPARE,
          code,
          outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
          cause: diagnosticCause(error),
        });
        options.onPreparationFailure?.(preparationRefusal(error));
      },
    );
  };
  const pinned = context.prepared.config.pinnedNodeId;
  if (options.prepareChannel === true && pinned !== undefined)
    run({ nodeId: pinned });
  return {
    ...ownerChannelActions(manager, options, run),
    stop: () => lifetime.abort(),
  };
}
