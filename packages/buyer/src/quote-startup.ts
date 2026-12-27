// Routes session-enabled buyers and preserves free inference for older free-only profiles.
import { buyerPaymentsUnresolved } from '@gyblos/node/buyer-chain';
import {
  PaidBuyerError,
  UnsentSellerBusyError,
} from '@gyblos/node/buyer-paid-error';
import { executeBuyerQuote } from '@gyblos/node/buyer-quote-execution';
import { bounded } from '@gyblos/node/operation';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { executeApiKeyFree } from './api-key-execution';
import { withBuyerApiKeys } from './api-key-runtime';
import { patientWait } from './busy-wait';
import { ownedChat, paidChatMode } from './chat-owned';
import { PAID_BUYER, PAID_BUYER_CODES, PAID_BUYER_HTTP_MS } from './constants';
import { executeSelectedBuyerFree } from './free-execution';
import { selectWinner, type FreeSelectionOptions } from './free-selection';
import type { ChatResult } from './free-sse';
import type { BuyerExecutionFactory } from './free-startup';
import { onBuyerSelectionFailure } from './free-telemetry';
import { unreachedSeller } from './free-turn';
import { selectAtLevel } from './level-selection';
import { listingRenewal } from './listing-renewal';
import { questionSent, routedRequest, told } from './model-routes';
import { questionNeeds } from './option-needs';
import { questionContext } from './option-refusals';
import { pinnedRefusals } from './pinned-refusal';
import {
  delegatedFreeResends,
  selectConfiguredThenOpen,
} from './quote-selection';
import type { BuyerSelectionConfig } from './selection-config';
import { classifyPaidError } from './session-errors';
import {
  endpointToken,
  type BuyerStartupOptions,
} from './session-requirements';
import { startSessionQuoteRuntime } from './session-startup';

type Options = BuyerStartupOptions;
type Context = Parameters<BuyerExecutionFactory>[0];
type Runtime = Awaited<ReturnType<BuyerExecutionFactory>>;

function admission(enter: Context['dependencies']['enter']) {
  let closed = false;
  let active = false;
  let idle = Promise.resolve();
  let finish = () => {};
  return {
    enter() {
      if (closed) throw new PaidBuyerError(PAID_BUYER_CODES.UNAVAILABLE);
      if (active) throw new PaidBuyerError(PAID_BUYER_CODES.BUSY);
      const release = enter?.();
      active = true;
      idle = new Promise((resolve) => {
        finish = resolve;
      });
      return () => {
        active = false;
        release?.();
        finish();
      };
    },
    stop() {
      closed = true;
      return idle;
    },
  };
}
function drain(state: ReturnType<typeof admission>) {
  return bounded(state.stop(), AbortSignal.timeout(PAID_BUYER.drainMs)).then(
    () => true,
    () => false,
  );
}
async function selectQuoted(
  context: Context,
  selection: FreeSelectionOptions,
  excluded: ReadonlySet<string>,
  signal: AbortSignal,
  request: BuyerSelectionConfig['request'],
) {
  return selectConfiguredThenOpen(
    context.prepared.config,
    request,
    signal,
    (policy, route) =>
      selectAtLevel(selectWinner)(
        context.prepared,
        {
          ...selection,
          optionRefusals: context.dependencies.optionRefusals,
          promoCode: context.prepared.config.promoCode,
        },
        excluded,
        signal,
        policy,
        route,
      ),
  );
}
function backInTurn({ wait }: ReturnType<typeof listingRenewal>) {
  return (error: unknown) => {
    if (!(error instanceof UnsentSellerBusyError)) throw error;
    wait.mark(error.nodeId, error.unreached);
    return undefined;
  };
}
function quoteExecutor(
  context: Context,
  options: Options,
  state: ReturnType<typeof admission>,
  buyer: string,
): Runtime['execute'] {
  return async (input, signal, onDelta, model, permission) => {
    let unfit = false;
    const retries = delegatedFreeResends(
      Boolean(permission && context.dependencies.resendAfterSend),
    );
    const request = routedRequest(context.prepared.config.request, model);
    const renewal = listingRenewal(
      undefined,
      patientWait(context.prepared.config, model),
      { ...told(model), rest: retries.lost.askAgain },
    );
    const routed = await executeBuyerQuote<ChatResult>(
      {
        enter: state.enter,
        unresolved: () => buyerPaymentsUnresolved(),
        retry: retries.lost.takeReturn,
        select: (excluded, selectionSignal) =>
          renewal
            .serve(selectionSignal, () =>
              selectQuoted(
                context,
                {
                  endpoint: context.endpoint,
                  buyer,
                  relayOnly: context.relayOnly,
                  onSellerFailure: options.onSellerFailure,
                  renewal,
                },
                retries.lost.excluding(excluded),
                selectionSignal,
                retries.request({
                  ...request,
                  maxAtomic:
                    permission?.ceiling(request.maxAtomic) ?? request.maxAtomic,
                  ...questionNeeds(input),
                }),
              ),
            )
            .catch(
              onBuyerSelectionFailure(
                selectionSignal,
                context.dependencies,
                Boolean(onDelta),
                model?.selection,
              ),
            ),
        free: (winner, executionSignal) =>
          executeApiKeyFree(permission, winner.quote, executionSignal, () =>
            retries.lost.counted(() =>
              executeSelectedBuyerFree(
                input,
                context.dependencies,
                winner,
                executionSignal,
                onDelta,
                () => questionSent(model?.dispatch),
                () => void (unfit = true),
                retries.onResend,
                unreachedSeller,
                retries.onRefused,
              ),
            ),
          ).catch(backInTurn(renewal)),
        paid: async () => {
          throw new PaidBuyerError(PAID_BUYER_CODES.UNSUPPORTED);
        },
      },
      signal,
    ).catch((error: unknown) => {
      throw retries.selectionError(error, unfit);
    });
    return { ...routed.result, execution: routed.kind };
  };
}
async function startQuoteRuntime(
  context: Context,
  options: Options,
): Promise<Runtime> {
  if (context.prepared.config.session)
    return startSessionQuoteRuntime(context, options);
  if (context.role.role !== P2P_ROLES.BUYER || !context.role.buyer)
    throw new PaidBuyerError(PAID_BUYER_CODES.UNAVAILABLE);
  const buyer = context.role.buyer;
  const token = await endpointToken();
  const state = admission(context.dependencies.enter);

  const { request } = context.prepared.config;
  return {
    execute: (...question) =>
      quoteExecutor(
        questionContext(context),
        options,
        state,
        buyer,
      )(...question),
    token,
    requestMs: PAID_BUYER_HTTP_MS,
    parallel: 1,
    classify: classifyPaidError,
    chat: (url) => ({
      ...ownedChat(
        request.selection.modelId,
        request.maxTokens,
        request.maxAtomic,
        url,
        token,
      ),
      ...paidChatMode(context.role.mint),
    }),
    drain: () => drain(state),
    close: async () => {
      await drain(state);
    },
  };
}
export function quoteBuyerExecution(options: Options): BuyerExecutionFactory {
  return async (context) => {
    const started = { ...options, rpcFetch: context.rpcFetch };
    if (!options.explainSellerRefusal)
      return withBuyerApiKeys(
        await startQuoteRuntime(context, started),
        context,
      );
    const refusals = pinnedRefusals(context.prepared, started);
    const runtime = await startQuoteRuntime(context, refusals.options);
    return withBuyerApiKeys(
      { ...runtime, execute: refusals.explained(runtime.execute) },
      context,
    );
  };
}
