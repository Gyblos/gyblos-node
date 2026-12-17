// Activates the shared session manager for explicit buyer policy; free quotes never build financial services.
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import {
  credentialGateFor,
  openingReconcilerFor,
  reportOpeningFailure,
} from './channel-observer';
import { ownedChat, paidChatMode } from './chat-owned';
import { listingGuardFor } from './confirmed-listing';
import { BUYER_OPENING_RECONCILE, PAID_BUYER_HTTP_MS } from './constants';
import { withQuestion } from './free-route';
import type { BuyerExecutionFactory } from './free-startup';
import { requireBuyerIdentity } from './identity';
import { recordChosenListing } from './listing-record';
import { routedRequest } from './model-routes';
import { withOpeningActivity } from './opening-activity';
import { delegatedFreeResends } from './quote-selection';
import { classifyPaidError } from './session-errors';
import { makeManager, type SessionState } from './session-manager';
import { preparationReason, prepareSellerChannel } from './session-prepare';
import {
  checkDesktopPool,
  endpointToken,
  type BuyerStartupOptions,
} from './session-requirements';
import * as retiring from './session-retirement';
import { routeScope, sessionRouter } from './session-routing';
import { choiceCeilings } from './session-seller-choice';
import { sessionPorts, sessionSelection } from './session-startup-ports';

type Context = Parameters<BuyerExecutionFactory>[0];

function sessionExecutor(
  context: Context,
  options: BuyerStartupOptions,
  manager: ReturnType<typeof makeManager>,
  state: SessionState,
  buyer: string,
  router: ReturnType<typeof sessionRouter>,
): Awaited<ReturnType<BuyerExecutionFactory>>['execute'] {
  return async (input, signal, onDelta, model, permission) => {
    const config = context.prepared.config;
    const request = routedRequest(config.request, model);
    if (model?.sellerChoice && !permission && request.maxAtomic !== '0') {
      await manager.prepareChoice(model.sellerChoice.expiresAt, signal);
      recordChosenListing(options.recordListing, model.sellerChoice);
    }
    const retries = delegatedFreeResends(
      Boolean(permission && context.dependencies.resendAfterSend),
    );
    const listingGuard = listingGuardFor(
      options,
      config.pinnedNodeId,
      request.maxAtomic,
      model?.sellerChoice,
    );
    const sessionPort = sessionSelection(
      context,
      options,
      buyer,
      () => retries.request(request),
      input,
      permission,
      manager.previousSeller,
      model?.sellerChoice,
    );
    const select = withQuestion(
      sessionPort,
      manager.questionFor(input, request.selection.modelId),
    );
    let unfit = false;
    const long = retiring.refusals(state, {
      ...config,
      chosen: Boolean(model?.sellerChoice),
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
      onUnfit: () => {
        unfit = true;
      },
      retries,
      long,
      select,
      listingGuard,
    });
    const routed = await router
      .execute(
        ports,
        signal,
        routeScope(
          request,
          choiceCeilings(options.desktopChosenPrices, model?.sellerChoice),
        ),
      )
      .catch(long.fail((error) => retries.selectionError(error, unfit)));
    return { ...routed.result, execution: routed.kind };
  };
}

async function checkOpeningsAtStart(
  context: Context,
  state: SessionState,
  lifetime: AbortSignal,
) {
  const reconcile = openingReconcilerFor(state, {
    rpcUrl: context.role.rpcUrl,
    diagnostics: context.diagnostics,
    retired: () => retiring.retiredSellers(state),
  });
  const pool = batchPoolPathsIn(process.env);
  const entries = await inspectBatchPool(pool, { includeLegacy: true });
  return reconcile(
    pool,
    entries.filter((row) => row.requestId === null),
    {
      keysBlocked: credentialGateFor(state),
      activeRequest: state.activeRequest,
    },
    AbortSignal.any([
      lifetime,
      AbortSignal.timeout(BUYER_OPENING_RECONCILE.budgetMs),
    ]),
  );
}

function startKeyGate(context: Context, state: SessionState) {
  const lifetime = new AbortController();
  return {
    bind: (blocked: () => Promise<boolean>) => {
      state.keysBlocked = blocked;
      const report = reportOpeningFailure(context.diagnostics);
      void checkOpeningsAtStart(context, state, lifetime.signal).catch(
        (error: unknown) => {
          if (!lifetime.signal.aborted) report(error);
        },
      );
    },
    stop: () => lifetime.abort(),
  };
}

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
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const keyGate = startKeyGate(context, state);
  const manager = makeManager(
    context,
    withOpeningActivity(state, options),
    policy,
    state,
  );
  state.releaseOpening = manager.resolveOpening;
  state.releaseHeldOpening = manager.releaseHeldOpening;
  const preparing = new AbortController();
  const pinned = prepared.config.pinnedNodeId;
  if (options.prepareChannel === true && pinned !== undefined)
    void prepareSellerChannel(
      context,
      options,
      manager,
      state,
      { nodeId: pinned },
      preparing.signal,
    ).catch((error: unknown) =>
      options.onPreparationFailure?.(preparationReason(error)),
    );
  const router = sessionRouter(context, manager.unresolved);
  const inspect = (run: () => ReturnType<typeof manager.reconcile>) => {
    if (router.activeRequests()) return sessionFail(SESSION_CODES.BUSY);
    return run();
  };
  const buyer = role.buyer;
  const execute = sessionExecutor(
    context,
    options,
    manager,
    state,
    buyer,
    router,
  );
  return {
    confirmKeyCharge: manager.confirmKeyCharge,
    bindKeysBlocked: keyGate.bind,
    inspectChannel: manager.inspectChannel,
    sellerChoice: true,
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
    prepareChannel: (choice: BuyerSellerChoice, signal: AbortSignal) =>
      prepareSellerChannel(
        context,
        options,
        manager,
        state,
        { nodeId: choice.nodeId, choice },
        signal,
      ).then(() => undefined),
    token,
    requestMs: PAID_BUYER_HTTP_MS,
    classify: classifyPaidError,
    execute,
    chat: (url) => ({
      ...ownedChat(
        prepared.config.request.selection.modelId,
        prepared.config.request.maxTokens,
        prepared.config.request.maxAtomic,
        url,
        token,
        {
          ...policy,
          settle: () =>
            inspect(() =>
              manager.settle(AbortSignal.timeout(PAID_BUYER_HTTP_MS)),
            ),
        },
      ),
      ...paidChatMode(role.mint),
    }),
    inspect: (_digest, signal = AbortSignal.timeout(PAID_BUYER_HTTP_MS)) =>
      inspect(() => manager.reconcile(signal)),
    drain: router.close,
    close: async () => {
      keyGate.stop();
      preparing.abort();
      await router.close();
      await manager.close();
    },
  };
}
