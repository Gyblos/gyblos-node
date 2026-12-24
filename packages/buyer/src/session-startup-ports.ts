import { AsyncLocalStorage } from 'node:async_hooks';

import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import type { BuyerRoutePorts } from '@gyblos/node/buyer-routing';
import { withBatchOutputLimit } from '@gyblos/protocol/batch-channel';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { inferenceNeedsTools } from '@gyblos/protocol/inference';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import {
  executeApiKeySession,
  recordApiKeyPayment,
  type reserveApiKey,
} from './api-key-execution';
import {
  guardedAffordableSelect,
  guardedSelect,
  recheckListing,
} from './confirmed-listing';
import { observeBuyerExecution } from './execution-observation';
import { selectWinner } from './free-selection';
import type { ChatResult } from './free-sse';
import type { BuyerExecutionFactory } from './free-startup';
import { onBuyerSelectionFailure } from './free-telemetry';
import { spareRequoted } from './idle-sparing';
import type { answeredSellers } from './known-sellers';
import { selectAtLevel } from './level-selection';
import { relisting, type ListingRenewal } from './listing-renewal';
import {
  attemptRouteStarted,
  questionSent,
  type ChatRequestDispatch,
  type RoutedModel,
} from './model-routes';
import { paidRequote, requotedPaidAttempt, settleAnswer } from './paid-attempt';
import { approvedPayment, stoppableTurn } from './paid-stop';
import { pinnedSelection } from './pinned-selection';
import {
  automaticPoolRoute,
  automaticRequest,
  delegatedFreeResends,
} from './quote-selection';
import {
  fittingSelect,
  freeSessionExecution,
  type FreeSessionManager,
} from './session-free';
import { makeManager, type SessionState } from './session-manager';
import {
  checkPaidSellerRequest,
  type BuyerStartupOptions,
} from './session-requirements';
import * as retiring from './session-retirement';
import { pinnedBusy } from './session-routing';
import {
  channelSelector,
  choiceLimits,
  lowerCeilings,
  prepareChosenSeller,
  verifyChosenOffer,
} from './session-seller-choice';

type Context = Parameters<BuyerExecutionFactory>[0];
type Execute = Awaited<ReturnType<BuyerExecutionFactory>>['execute'];

interface SessionPortDependencies {
  context: Context;
  manager: ReturnType<typeof makeManager>;
  state: SessionState;
  request: Context['prepared']['config']['request'];
  input: Parameters<Execute>[0];
  permission: Parameters<typeof reserveApiKey>[0];
  onDelta: Parameters<Execute>[2];
  model: RoutedModel | undefined;
  onUnfit: () => void;
  retries: ReturnType<typeof delegatedFreeResends>;
  long: ReturnType<typeof retiring.refusals>;
  select: BuyerRoutePorts<ChatResult>['select'];
  listingGuard?: Parameters<typeof settleAnswer>[0];
  renewal?: ListingRenewal;
}

type RouteContext = {
  prepared: { config: Context['prepared']['config'] };
  role: Context['role'];
  dependencies: Context['dependencies'];
  diagnostics?: Context['diagnostics'];
};
type RouteManager = PaidManager &
  FreeSessionManager &
  Pick<ReturnType<typeof makeManager>, 'pinned' | 'retired'>;
export interface RoutePortDependencies extends Omit<
  SessionPortDependencies,
  'context' | 'manager'
> {
  context: RouteContext;
  manager: RouteManager;
}

export function sessionSelection(
  context: Context,
  options: BuyerStartupOptions,
  buyer: string,
  getRequest: () => Context['prepared']['config']['request'],
  input: Parameters<Execute>[0],
  permission: Parameters<typeof reserveApiKey>[0],
  previousSeller: ReturnType<typeof makeManager>['previousSeller'],
  choice?: BuyerSellerChoice,
  renewal?: ListingRenewal,
  answers?: Pick<ReturnType<typeof answeredSellers>, 'known' | 'watching'>,
): BuyerRoutePorts<ChatResult>['select'] {
  const { prepared, endpoint, relayOnly } = context;
  const { promoCode } = prepared.config;
  const known = answers?.known;
  const shared = { endpoint, buyer, relayOnly, renewal, promoCode, known };
  return (excluded: Set<string>, current, route) => {
    const request = getRequest();
    const policy = {
      ...request,
      maxAtomic:
        route.maxAtomic ??
        permission?.ceiling(request.maxAtomic) ??
        request.maxAtomic,
      priceCeilings:
        request.maxAtomic === '0' ? request.priceCeilings : route.priceCeilings,
      ...(inferenceNeedsTools(input) ? { tools: true as const } : {}),
    };
    const select = channelSelector(
      prepared,
      {
        ...shared,
        onSellerFailure: options.onSellerFailure,
        onPinnedBusy: pinnedBusy,
      },
      excluded,
      current,
      previousSeller,
      selectAtLevel(selectWinner),
    );
    if (choice) {
      if (permission) return sessionFail(SESSION_CODES.BINDING);
      const chosen = prepareChosenSeller(prepared, choice);
      const ceilings = choiceLimits(options, choice, policy, request);
      return selectAtLevel(selectWinner)(
        chosen.prepared,
        { ...shared, ...answers?.watching({}) },
        excluded,
        current,
        { ...policy, priceCeilings: ceilings },
        { pinnedNodeId: choice.nodeId, question: route.question },
      ).then((winner) => {
        verifyChosenOffer(choice, winner);
        return { ...winner, seller: chosen.seller, unlisted: undefined };
      });
    }
    return select(
      automaticRequest(prepared.config, policy),
      automaticPoolRoute(prepared.config, route),
    );
  };
}

type PaidManager = Pick<
  ReturnType<typeof makeManager>,
  'preflight' | 'checkChannel' | 'execute' | 'unresolved'
>;

export async function executePaidSession(
  manager: PaidManager,
  state: SessionState,
  winner: Parameters<BuyerRoutePorts<ChatResult>['paid']>[0],
  input: Parameters<Execute>[0],
  current: AbortSignal,
  onDelta?: (
    text: string,
    requestDigest?: string,
    reasoning?: boolean,
  ) => Promise<void>,
  sending?: () => void,
  permission?: BuyerApiKeyOperation,
  openingIntent?: string,
  progress?: () => void,
  dispatch?: ChatRequestDispatch,
  replacementConfirmed = false,
  requoted = false,
  guard?: SessionPortDependencies['listingGuard'],
): Promise<ChatResult> {
  const { quote } = winner;
  current.throwIfAborted();
  await manager.preflight(quote, input, current);
  current.throwIfAborted();
  const confirmed = await manager.checkChannel(
    quote,
    current,
    openingIntent,
    !!permission,
    replacementConfirmed,
    requoted,
  );
  if (guard && !current.aborted) await recheckListing(guard, winner);
  current.throwIfAborted();
  if (retiring.stoppedSellers(state).includes(winner.nodeId))
    throw new retiring.RetiredSellerChannel(winner.nodeId);
  const id = quote.offer.requestId;
  if (state.selections.has(id)) return sessionFail(SESSION_CODES.BINDING);
  const scope = (state.openingIntent ??= new AsyncLocalStorage());
  const turn = stoppableTurn(current);
  state.selections.set(id, {
    ...winner,
    stopping: turn.stopping,
    stop: turn.stop,
    permission,
    progress,
    dispatch,
    ...(confirmed === true && !permission && { replacementConfirmed: true }),
  });
  attemptRouteStarted(dispatch, true);
  state.sending.set(id, () => {
    questionSent(dispatch);
    sending?.();
    turn.dispatched();
  });
  let result: Awaited<ReturnType<typeof manager.execute>>;
  try {
    result = await scope.run(openingIntent, () =>
      executeApiKeySession(permission, winner.nodeId, () =>
        manager.execute(
          winner.quote,
          input,
          turn.work,
          onDelta
            ? (text, reasoning) =>
                onDelta(text, winner.quote.offer.requestDigest, reasoning)
            : undefined,
        ),
      ),
    );
  } catch (error) {
    throw turn.refused(error, winner.nodeId, dispatch);
  } finally {
    turn.close(state, id);
  }
  const payment = approvedPayment(quote.offer.maxAtomic, result.approval);
  await recordApiKeyPayment(permission, payment);
  return {
    ...result.value,
    payment,
    reasoningLevel: quote.offer.reasoning,
  };
}

export function freeAttemptSending(
  model: RoutedModel | undefined,
  sending?: () => void,
): () => void {
  attemptRouteStarted(model?.dispatch, false);
  return () => {
    questionSent(model?.dispatch);
    sending?.();
  };
}

type PinnedDependencies = Pick<
  RoutePortDependencies,
  'context' | 'manager' | 'request' | 'onDelta' | 'model'
>;

function pinnedRouteSelect(
  dependencies: PinnedDependencies,
  select: BuyerRoutePorts<ChatResult>['select'],
  defers?: ListingRenewal['defers'],
) {
  return pinnedSelection(
    dependencies.manager.pinned,
    dependencies.context.prepared.config.pinnedNodeId,
    dependencies.request.maxAtomic,
    select,
    (current) =>
      onBuyerSelectionFailure(
        current,
        dependencies.context.dependencies,
        Boolean(dependencies.onDelta),
        dependencies.model?.selection,
      ),
    dependencies.manager.retired,
    defers,
  );
}

export function sessionPorts(
  dependencies: SessionPortDependencies,
): BuyerRoutePorts<ChatResult> {
  const ports = routePorts(dependencies);
  const defers = dependencies.renewal?.defers;
  const select = pinnedRouteSelect(dependencies, ports.select, defers);
  return { ...ports, select };
}

export function routePorts(
  dependencies: RoutePortDependencies,
): BuyerRoutePorts<ChatResult> {
  const { context, manager, input, permission, onDelta } = dependencies;
  const { model, onUnfit, retries, long, select } = dependencies;
  const config = context.prepared.config;
  const paidInput = withBatchOutputLimit(input);
  const freeExecution = freeSessionExecution(
    context,
    manager,
    input,
    permission,
    onDelta,
    onUnfit,
    retries,
    model?.explicitFree === true,
  );
  const guard = dependencies.listingGuard;
  const routeSelect = fittingSelect(
    config.discovery?.paidAuto && !model?.sellerChoice
      ? guardedAffordableSelect(select, manager, paidInput, guard)
      : guardedSelect(select, guard),
    input,
    onUnfit,
    parseBuyerRoutingPolicy(config.routing),
  );
  return long.route({
    takeFreeResend: retries.takeFreeResend,
    takeRefusal: long.takeRefusal,
    select: routeSelect,
    relist: dependencies.renewal?.relist,
    free: (winner, current, sending) =>
      freeExecution(winner, current, freeAttemptSending(model, sending)),
    paid: paidRoute(dependencies, paidInput, select),
  });
}

function paidRoute(
  dependencies: RoutePortDependencies,
  paidInput: RoutePortDependencies['input'],
  select: BuyerRoutePorts<ChatResult>['select'],
): BuyerRoutePorts<ChatResult>['paid'] {
  const { context, manager, state, request, permission } = dependencies;
  const { onDelta, model, retries, long, listingGuard, renewal } = dependencies;
  const guarded = relisting(renewal, guardedSelect(select, listingGuard));
  return (
    winner,
    current,
    sending,
    progress,
    routeCeilings = request.priceCeilings,
  ) =>
    long.paid(winner.nodeId, async () => {
      if (retries.failure()) throw retries.failure();
      if (model?.freeOnly) return sessionFail(SESSION_CODES.LIMIT);
      return requotedPaidAttempt(
        (attempt, requoted) =>
          observeBuyerExecution(
            context.dependencies,
            attempt,
            paidInput,
            current,
            onDelta,
            (emit) => {
              checkPaidSellerRequest(request, context.role, attempt.quote);
              return executePaidSession(
                manager,
                state,
                attempt,
                paidInput,
                current,
                emit,
                sending,
                permission,
                model?.openingIntent,
                () => {
                  progress?.();
                  model?.progress?.();
                },
                model?.dispatch,
                model?.replacementConfirmed === true && !requoted,
                retiring.paysFromOpenChannel(attempt, requoted, model),
                listingGuard,
              ).then(settleAnswer(listingGuard, attempt));
            },
          ),
        winner,
        spareRequoted(
          state,
          paidRequote(
            pinnedRouteSelect(dependencies, guarded),
            current,
            Boolean(model?.sellerChoice),
            manager.unresolved,
            context.diagnostics,
            select,
            listingGuard?.marginNodeId === winner.nodeId
              ? lowerCeilings(routeCeilings, request.priceCeilings)
              : listingGuard?.autoCeilings &&
                  lowerCeilings(routeCeilings, listingGuard.autoCeilings),
          ),
        ),
        context.diagnostics,
        renewal && ((busy) => renewal.turn(busy, current)),
      );
    });
}
