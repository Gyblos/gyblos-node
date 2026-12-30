// Activates the shared session manager for explicit buyer policy; free quotes never build financial services.
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import type { BindKeyReview } from './api-key-follow-up';
import { reportOpeningFailure } from './channel-reconcile-observer';
import { ownedChat, paidChatMode } from './chat-owned';
import { listingGuardFor } from './confirmed-listing';
import { BUYER_OPENING_RECONCILE, PAID_BUYER_HTTP_MS } from './constants';
import { withQuestion } from './free-route';
import type { BuyerExecutionFactory } from './free-startup';
import { requireBuyerIdentity } from './identity';
import { answeredSellers } from './known-sellers';
import { recordChosenListing } from './listing-record';
import { busyRefusals } from './listing-renewal';
import { routedRequest, type RoutedModel } from './model-routes';
import { withOpeningActivity } from './opening-activity';
import { openingChannels } from './opening-channels';
import { questionContext } from './option-refusals';
import { fundedQuestion, refusedByOlder } from './paid-answer';
import { stopAnswers } from './paid-stop';
import { pinnedFallback } from './pinned-policy';
import { delegatedFreeResends } from './quote-selection';
import { rememberedFor } from './selection-cache';
import { classifyPaidError } from './session-errors';
import { makeManager, type SessionState } from './session-manager';
import { startChannelPreparation } from './session-prepare';
import {
  checkDesktopPool,
  endpointToken,
  type BuyerStartupOptions,
} from './session-requirements';
import * as retiring from './session-retirement';
import {
  chosenScope,
  doubtfulWithKeys,
  reviewedSelection,
  sellerDoubts,
  sessionRouter,
} from './session-routing';
import { sessionPorts, sessionSelection } from './session-startup-ports';
import { turnWaiting } from './turn-waiting';
import { welcomeBudget, welcomeRoute } from './welcome-execution';

type Context = Parameters<BuyerExecutionFactory>[0];

function guardFor(
  options: BuyerStartupOptions,
  { pinnedNodeId, discovery }: Context['prepared']['config'],
  { maxAtomic, priceCeilings }: ReturnType<typeof routedRequest>,
  model: RoutedModel | undefined,
) {
  return listingGuardFor(
    options,
    pinnedNodeId,
    maxAtomic,
    model?.sellerChoice,
    discovery?.paidAuto ? priceCeilings : undefined,
  );
}

async function prepareChosen(
  manager: ReturnType<typeof makeManager>,
  options: BuyerStartupOptions,
  chosen: Parameters<typeof recordChosenListing>[1] | undefined,
  signal: AbortSignal,
) {
  if (!chosen) return;
  await manager.prepareChoice(signal, chosen.modelId);
  recordChosenListing(options.recordListing, chosen);
}

const fixedSeller = (config: Context['prepared']['config'], chosen: boolean) =>
  chosen || (config.pinnedNodeId !== undefined && !pinnedFallback(config));

type Execute = Awaited<ReturnType<BuyerExecutionFactory>>['execute'];
interface Asking {
  answers: ReturnType<typeof answeredSellers>;
  ended: AbortSignal;
}
function untilAnswered(
  context: Context,
  asked: (context: Context, ended: AbortSignal) => Execute,
): Execute {
  return (...question) => {
    const asking = new AbortController();
    return asked(
      questionContext(context),
      asking.signal,
    )(...question).finally(() => asking.abort());
  };
}

function sessionExecutor(
  context: Context,
  options: BuyerStartupOptions,
  manager: ReturnType<typeof makeManager>,
  state: SessionState,
  buyer: string,
  router: ReturnType<typeof sessionRouter>,
  { answers, ended }: Asking,
): Execute {
  const access = context.sessionAccess?.welcome;
  const prices = options.desktopChosenPrices;
  const welcome = welcomeRoute(context, manager, buyer, options);
  return async (input, signal, onDelta, model, permission) => {
    const config = context.prepared.config;
    const base = routedRequest(config.request, model);
    const only = model?.welcomeOnly;
    const { credit, request } = await welcomeBudget(base, access, only);
    if (credit) return welcome(input, signal, onDelta, model, permission);
    if (!permission && request.maxAtomic !== '0')
      await prepareChosen(manager, options, model?.sellerChoice, signal);
    const resends = Boolean(permission && context.dependencies.resendAfterSend);
    const retries = delegatedFreeResends(resends);
    const listingGuard = guardFor(options, config, request, model);
    const wait = turnWaiting(config, options, model?.dispatch, manager);
    const { renewal } = wait;
    const sessionPort = sessionSelection(
      context,
      answers.watching(options),
      buyer,
      () => retries.request(request),
      input,
      permission,
      manager.previousSeller,
      model?.sellerChoice,
      renewal,
      answers,
      manager.channelWidth,
    );
    const funds = { manager, config, permission };
    const question = fundedQuestion(funds, input, request);
    let unfit = false;
    const chosen = Boolean(model?.sellerChoice);
    const { select, doubtful } = reviewedSelection(
      withQuestion(sessionPort, question),
      chosen ? undefined : doubtfulWithKeys(manager, state),
      sellerDoubts(manager, state),
    );
    const long = retiring.refusals(state, {
      ...config,
      chosen,
      doubtful,
      ...busyRefusals(renewal, question),
    });
    const ports = sessionPorts({
      context,
      manager,
      state,
      request,
      input,
      permission,
      onDelta,
      model,
      onUnfit: () => void (unfit = true),
      retries,
      long,
      question,
      select,
      listingGuard,
      renewal,
      asked: { ended, limited: !!permission && !fixedSeller(config, chosen) },
    });
    Object.assign(ports, wait.ports, { relist: long.relisting(renewal.turn) });
    const failed = (error: unknown) =>
      retries.selectionError(error, unfit || refusedByOlder(question, renewal));
    const routed = await router
      .execute(ports, signal, chosenScope(request, prices, model?.sellerChoice))
      .catch(long.fail(failed));
    return { ...routed.result, execution: routed.kind };
  };
}

function startKeyGate(
  context: Context,
  state: SessionState,
  manager: ReturnType<typeof makeManager>,
) {
  const lifetime = new AbortController();
  return {
    bind: ((blocked, review, sellers, awaited) => {
      state.keysBlocked = blocked;
      state.reviewKeys = review;
      state.keySellers = sellers;
      state.awaitedQuestions = awaited;
      const report = reportOpeningFailure(context.diagnostics);
      void manager
        .returnExpired(
          AbortSignal.any([
            lifetime.signal,
            AbortSignal.timeout(BUYER_OPENING_RECONCILE.budgetMs),
          ]),
        )
        .catch((error: unknown) => {
          if (!lifetime.signal.aborted) report(error);
        });
    }) satisfies BindKeyReview,
    stop: () => lifetime.abort(),
  };
}

function sessionChat(
  context: Context,
  policy: NonNullable<Context['prepared']['config']['session']>,
  token: Awaited<ReturnType<typeof endpointToken>>,
  settle: () => ReturnType<ReturnType<typeof makeManager>['settle']>,
  stop: () => boolean,
) {
  const { prepared, role } = context;
  return (url: string) => ({
    ...ownedChat(
      prepared.config.request.selection.modelId,
      prepared.config.request.maxTokens,
      prepared.config.request.maxAtomic,
      url,
      token,
      { ...policy, settle },
    ),
    ...paidChatMode(role.mint),
    stop,
  });
}

function recentSellers(state: SessionState) {
  return answeredSellers(async () => {
    const stopped = retiring.stoppedSellers(state);
    const open = await retiring.usableChannels(state);
    return open.filter((nodeId) => !stopped.includes(nodeId));
  });
}

const sessionState = ({ stats }: Context['prepared']): SessionState => ({
  selections: new Map(),
  sending: new Map(),
  brokenJson: rememberedFor(stats).brokenJson,
});

export async function startSessionQuoteRuntime(
  context: Context,
  options: BuyerStartupOptions,
): Promise<Awaited<ReturnType<BuyerExecutionFactory>>> {
  const { prepared, role } = context;
  const policy = prepared.config.session;
  if (!policy || role.role !== P2P_ROLES.BUYER || !role.buyer)
    return sessionFail();
  requireBuyerIdentity(prepared.config, prepared.identity);
  const token = await endpointToken();
  const state = sessionState(prepared);
  const answers = recentSellers(state);
  const manager = answers.recording(
    makeManager(context, withOpeningActivity(state, options), policy, state),
  );
  state.opening = () => openingChannels(doubtfulWithKeys(manager, state));
  const keyGate = startKeyGate(context, state, manager);
  state.releaseOpening = manager.resolveOpening;
  state.releaseHeldOpening = manager.releaseHeldOpening;
  state.checkHeldOpening = manager.checkHeldOpening;
  state.closedReview = manager;
  const preparing = startChannelPreparation(context, options, manager, state);
  const buyer = role.buyer;
  const router = sessionRouter(context, sellerDoubts(manager, state), manager);
  void manager.followDoubts().catch(() => undefined);
  const inspect = (run: () => ReturnType<typeof manager.reconcile>) =>
    router.activeRequests() ? sessionFail(SESSION_CODES.BUSY) : run();
  const execute = untilAnswered(context, (context, ended) =>
    sessionExecutor(context, options, manager, state, buyer, router, {
      answers,
      ended,
    }),
  );
  return {
    known: answers.known,
    confirmKeyCharge: manager.confirmKeyCharge,
    keyFollowUp: manager.keyFollowUp,
    bindKeysBlocked: keyGate.bind,
    inspectChannel: manager.inspectChannel,
    sellerChoice: true,
    windowSize: manager.windowSize,
    closeChannel: (nodeId, signal) =>
      router.activeRequests()
        ? sessionFail(SESSION_CODES.BUSY)
        : manager.closeChannel(nodeId, signal),
    reconcilePool: () =>
      checkDesktopPool(manager, () => router.activeRequests() > 0),
    preparePaidChat:
      options.preparePaidTokenizer && prepared.config.request.maxAtomic !== '0'
        ? manager.preparePaidChat
        : undefined,
    prepareChannel: preparing.prepareChannel,
    token,
    requestMs: PAID_BUYER_HTTP_MS,
    classify: classifyPaidError,
    execute,
    chat: sessionChat(
      context,
      policy,
      token,
      () =>
        inspect(() => manager.settle(AbortSignal.timeout(PAID_BUYER_HTTP_MS))),
      stopAnswers(state),
    ),
    inspect: (_digest, signal = AbortSignal.timeout(PAID_BUYER_HTTP_MS)) =>
      inspect(() => manager.reconcile(signal)),
    drain: router.close,
    close: async () => {
      keyGate.stop();
      preparing.stop();
      await router.close();
      await manager.close();
    },
  };
}
