import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import type {
  BuyerRoutePorts,
  QuestionBound,
} from '@gyblos/node/buyer-routing';
import type { PoolQuestion } from '@gyblos/node/idle-deposit-release';
import {
  BATCH_CHANNEL,
  withBatchOutputLimit,
} from '@gyblos/protocol/batch-channel';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import type { reserveApiKey } from './api-key-execution';
import { guardedAffordableSelect, guardedSelect } from './confirmed-listing';
import { observeBuyerExecution } from './execution-observation';
import { selectWinner } from './free-selection';
import type { ChatDelta, ChatResult } from './free-sse';
import type { BuyerExecutionFactory } from './free-startup';
import { onBuyerSelectionFailure } from './free-telemetry';
import { spareRequoted } from './idle-sparing';
import type { answeredSellers } from './known-sellers';
import { selectAtLevel } from './level-selection';
import { relisting, type ListingRenewal } from './listing-renewal';
import {
  attemptRouteStarted,
  questionSent,
  type RoutedModel,
} from './model-routes';
import { questionNeeds } from './option-needs';
import { paidOptions } from './option-refusals';
import {
  answerFit,
  askingFor,
  fittedPreflight,
  withinFunds,
  type AnswerFit,
} from './paid-answer';
import { paidRequote, requotedPaidAttempt, settleAnswer } from './paid-attempt';
import { executePaidSession, type PaidManager } from './paid-execution';
import { stoppableRests } from './paid-stop';
import { pinnedSelection } from './pinned-selection';
import {
  automaticPoolRoute,
  automaticRequest,
  delegatedFreeResends,
} from './quote-selection';
import { routedLimits } from './requote-terms';
import {
  fittingSelect,
  freeSessionExecution,
  returningFree,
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
  prepareChosenSeller,
  verifyChosenOffer,
} from './session-seller-choice';

export { executePaidSession } from './paid-execution';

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
  question?: QuestionBound;
  asked?: PoolQuestion;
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
  channelWidth?: ReturnType<typeof makeManager>['channelWidth'],
): BuyerRoutePorts<ChatResult>['select'] {
  const { prepared, endpoint, relayOnly } = context;
  const { promoCode } = prepared.config;
  const known = answers?.known;
  const { optionRefusals } = context.dependencies;
  const shared = {
    endpoint,
    channelWidth,
    buyer,
    relayOnly,
    renewal,
    promoCode,
    known,
    optionRefusals,
  };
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
      ...questionNeeds(input),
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
  const fit = answerFit(paidInput, dependencies.question);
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
      ? guardedAffordableSelect(
          select,
          fittedPreflight(manager, fit),
          paidInput,
          guard,
        )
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
    free: returningFree(
      (winner, current, sending) =>
        freeExecution(winner, current, freeAttemptSending(model, sending)),
      routeSelect,
      retries,
    ),
    paid: paidRoute(dependencies, fit, select),
  });
}

type PaidRoute = BuyerRoutePorts<ChatResult>['paid'];
function paidRun(
  dependencies: RoutePortDependencies,
  fit: AnswerFit,
  current: AbortSignal,
  sending?: () => void,
  progress?: () => void,
) {
  const { context, manager, state, request, permission, model } = dependencies;
  const { listingGuard } = dependencies;
  return async (attempt: Parameters<PaidRoute>[0], requoted: boolean) => {
    const input = await fit(attempt.quote.offer);
    const execute = (emit: Parameters<Execute>[2]) => {
      checkPaidSellerRequest(request, context.role, attempt.quote);
      return executePaidSession(
        manager,
        state,
        attempt,
        input,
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
        dependencies.asked,
      ).then(settleAnswer(listingGuard, attempt));
    };
    return paidOptions(
      context.dependencies.optionRefusals,
      attempt,
      dependencies.input,
      input,
      dependencies.onDelta,
      (delta) =>
        observeBuyerExecution(
          context.dependencies,
          attempt,
          input,
          current,
          delta,
          execute,
        ),
    );
  };
}

function paidRoute(
  dependencies: RoutePortDependencies,
  fit: AnswerFit,
  select: BuyerRoutePorts<ChatResult>['select'],
): PaidRoute {
  const { context, manager, state, request } = dependencies;
  const { model, retries, long, listingGuard, renewal } = dependencies;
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
      const run = paidRun(dependencies, fit, current, sending, progress);
      const requote = (maxTokens: number) =>
        spareRequoted(
          state,
          paidRequote(
            askingFor(
              pinnedRouteSelect(dependencies, guarded),
              dependencies.question,
              maxTokens,
            ),
            current,
            Boolean(model?.sellerChoice),
            manager.unresolved,
            context.diagnostics,
            select,
            routedLimits(
              winner,
              routeCeilings,
              request.priceCeilings,
              listingGuard,
              Boolean(model?.sellerChoice),
            ),
          ),
        );
      const quoted = requote(winner.quote.offer.maxTokens);
      const rests =
        renewal &&
        stoppableRests(state, current, renewal.engineRest, model?.dispatch);
      return requotedPaidAttempt(
        withinFunds(run, requote),
        winner,
        (previous, limit) => {
          const next = quoted(previous, limit);
          return rests ? rests.priced(next) : next;
        },
        context.diagnostics,
        renewal && ((busy) => renewal.turn(busy, current)),
        rests?.rest,
      );
    });
}
