import { MAINNET, MAINNET_USDC } from '@gyblos/config';
import {
  parseWelcome,
  WELCOME_STATUS as W,
  WELCOME_NODES,
} from '@gyblos/config/desktop-login';
import type { BuyerApiKeyOperation } from '@gyblos/node/buyer-api-keys';
import {
  markRequestDispatch,
  markRequestWinner,
} from '@gyblos/node/request-timing';
import { nodeKeySigner } from '@gyblos/node/roles';
import { BUYER_AUTH_ROUTES } from '@gyblos/protocol/buyer-auth';
import { OFFER_PRICING_KINDS, P2P_ROLES } from '@gyblos/protocol/constants';
import { signFreeCreditMessage } from '@gyblos/protocol/free-credit';
import {
  buildFreeExecutionRequest,
  welcomeUse,
  type FreeExecutionBuildInput,
} from '@gyblos/protocol/free-execution';
import type { Signer } from '@gyblos/protocol/signing';

import { executeApiKeyFree } from './api-key-execution';
import { FREE_BUYER_CODES } from './constants';
import { FreeBuyerError } from './free-chat-error';
import type { FreeBuyerDependencies, FreeWinner } from './free-execution';
import { selectWinner } from './free-selection';
import type { BuyerExecutionFactory } from './free-startup';
import { lostPlaces, placeTaken, refuseTooLong, TakenPlace } from './free-turn';
import { estimatedInputTokens, fittedAnswer } from './input-size';
import { NO_REASONING } from './level-selection';
import { questionSent, routedRequest } from './model-routes';
import { questionNeeds, servedOptions } from './option-needs';
import { freeRefusal, type OptionRefusals } from './option-refusals';
import type { SessionRequest } from './profile-login';
import type { BuyerProfile } from './profile-session';
import { afterTaken } from './quote-selection';
import type { makeManager } from './session-manager';
import type { BuyerStartupOptions } from './session-requirements';
import {
  choiceLimits,
  prepareChosenSeller,
  verifyChosenOffer,
} from './session-seller-choice';
import { turnWaiting } from './turn-waiting';

type Context = Parameters<BuyerExecutionFactory>[0];
type Execute = Awaited<ReturnType<BuyerExecutionFactory>>['execute'];
function stop(): never {
  throw new FreeBuyerError(FREE_BUYER_CODES.UNAVAILABLE);
}

export function welcomeAccess(
  profile: BuyerProfile,
  request: SessionRequest,
  now: () => number,
) {
  return {
    async required() {
      const saved = await profile.read();
      if (!saved?.session) return stop();
      return saved.useUsdc === false;
    },
    async balance(signal: AbortSignal) {
      const saved = await profile.read();
      if (!saved?.session || saved.useUsdc !== false) return stop();
      const session = await profile.checked(saved.session);
      const data = await request(
        BUYER_AUTH_ROUTES.CREDIT_STATUS,
        { refreshToken: session.refreshToken },
        signal,
      );
      const status = parseWelcome(data);
      if (
        status.status !== W.GRANTED ||
        status.expiresAt <= now() ||
        !data ||
        typeof data !== 'object' ||
        !('grant' in data) ||
        typeof data.grant !== 'string'
      )
        return stop();
      return { grant: data.grant, valueUsdMicros: status.valueUsdMicros };
    },
  };
}

interface Spend {
  onDelta?: (text: string) => Promise<void>;
  signal: AbortSignal;
  input: FreeExecutionBuildInput;
  modelId: string;
  nodeId: string;
  sign: Signer;
  balance: ReturnType<typeof welcomeAccess>['balance'];
  select: (maximum: number) => Promise<FreeWinner>;
  execute: FreeBuyerDependencies['execute'];
  beforeExecute: () => void;
  turn: (taken: TakenPlace, signal: AbortSignal) => Promise<boolean>;
  permission?: BuyerApiKeyOperation;
  optionRefusals?: OptionRefusals;
  resendAfterSend?: boolean;
}
type Credit = Awaited<ReturnType<Spend['balance']>>;

export async function executeWelcome(options: Spend) {
  const { signal } = options;
  signal.throwIfAborted();
  const credit = await options.balance(signal);
  if (!credit.valueUsdMicros) return stop();
  refuseTooLong(options.input);
  const lost = lostPlaces();
  let { input } = options;
  for (;;) {
    const winner = await options
      .select(credit.valueUsdMicros)
      .catch((error: unknown) => {
        const answer = lost.answer();
        throw answer ? afterTaken(answer, error) : error;
      });
    const response = await spendOnce(
      { ...options, input },
      credit,
      winner,
    ).catch((error: unknown) => {
      if (error instanceof TakenPlace) return error;
      throw error;
    });
    if (!response) {
      input = servedOptions(input, {});
      continue;
    }
    if (!(response instanceof TakenPlace)) return response;
    lost.add(response);
    if (!(await options.turn(response, signal))) throw response.answer;
  }
}

async function spendOnce(
  options: Spend,
  { grant, valueUsdMicros }: Credit,
  winner: FreeWinner,
) {
  const { signal, input, nodeId, modelId, permission } = options;
  const { quote } = winner;
  const { offer } = quote;
  if (
    winner.nodeId !== nodeId ||
    offer.nodeId !== nodeId ||
    offer.selection.modelId !== modelId ||
    offer.network !== MAINNET ||
    offer.mint !== MAINNET_USDC
  )
    return stop();
  const use = welcomeUse(quote, grant);
  if (use.maxUsdMicros > valueUsdMicros) return stop();
  const maxTokens = fittedAnswer(input, offer);
  if (!maxTokens) return stop();
  signal.throwIfAborted();
  const useSignature = await signFreeCreditMessage('use', use, options.sign);
  const body = buildFreeExecutionRequest(
    quote,
    { ...servedOptions(input, offer), maxTokens },
    { grant, useSignature },
  );
  const { onDelta } = options;
  let delivered = false;
  return executeApiKeyFree(permission, quote, signal, async () => {
    signal.throwIfAborted();
    markRequestWinner();
    const result = await options
      .execute(
        winner,
        body,
        signal,
        onDelta &&
          (async (text) => {
            delivered = true;
            await onDelta(text);
          }),
        (path) => {
          options.beforeExecute();
          markRequestDispatch(path);
        },
      )
      .catch((error: unknown) => {
        if (delivered || signal.aborted) throw error;
        if (placeTaken(error)) throw new TakenPlace(nodeId, error);
        const refusal = freeRefusal(options, input, winner, body, error);
        if (!refusal?.askAgain || !options.resendAfterSend) throw error;
        return undefined;
      });
    if (result) options.optionRefusals?.confirm?.();
    return result && { ...result, execution: OFFER_PRICING_KINDS.FREE };
  });
}

export async function welcomeBudget<
  T extends { maxAtomic: string; selection: { modelId: string } },
>(request: T, access?: { required(): Promise<boolean> }, only = false) {
  if (request.maxAtomic === '0' || !(await access?.required())) {
    if (only) return stop();
    return { credit: false, request };
  }
  if (WELCOME_NODES.some((row) => row.id === request.selection.modelId))
    return { credit: true, request };
  return {
    credit: false,
    request: {
      ...request,
      maxAtomic: '0',
      priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
    },
  };
}

export function welcomeRoute(
  context: Context,
  manager: ReturnType<typeof makeManager>,
  buyer: string,
  options: Pick<
    BuyerStartupOptions,
    'desktopChosenPrices' | 'onSellerBusy'
  > = {},
): Execute {
  return async (input, signal, onDelta, model, permission) => {
    const { prepared, endpoint, relayOnly, sessionAccess } = context;
    const access = sessionAccess?.welcome;
    const request = routedRequest(prepared.config.request, model);
    const choice = model?.sellerChoice;
    const modelId = request.selection.modelId;
    const nodeId = WELCOME_NODES.find((row) => row.id === modelId)?.node;
    if (
      !nodeId ||
      !access ||
      request.network !== MAINNET ||
      (prepared.config.pinnedNodeId ?? nodeId) !== nodeId ||
      (choice && (choice.nodeId !== nodeId || permission))
    )
      return stop();
    await manager.checkInterruptedQuestion(input, permission?.keyId, signal);
    manager.checkBeforeExternalExecution(nodeId);
    const { renewal } = turnWaiting(prepared.config, options, model?.dispatch, {
      releaseConnection: () => {},
    });
    const chosen = choice ? prepareChosenSeller(prepared, choice) : undefined;
    const { optionRefusals, resendAfterSend, execute } = context.dependencies;
    return executeWelcome({
      optionRefusals,
      resendAfterSend,
      onDelta,
      signal,
      input,
      permission,
      nodeId,
      modelId,
      sign: await nodeKeySigner(P2P_ROLES.BUYER),
      balance: access.balance,
      turn: renewal.turn,
      async select(available) {
        const limit =
          permission?.ceiling(request.maxAtomic) ?? request.maxAtomic;
        const maxAtomic =
          BigInt(limit) > BigInt(available) ? String(available) : limit;
        if (maxAtomic === '0') return stop();
        const winner = await renewal.serve(signal, () =>
          selectWinner(
            chosen?.prepared ?? prepared,
            { endpoint, buyer, relayOnly, renewal, optionRefusals },
            new Set(),
            signal,
            {
              ...request,
              ...NO_REASONING,
              maxAtomic,
              inputTokens: estimatedInputTokens(input),
              priceCeilings: choice
                ? choiceLimits(options, choice, request, request)
                : request.priceCeilings,
              ...questionNeeds(input),
            },
            { pinnedNodeId: nodeId, open: true },
          ),
        );
        if (choice) verifyChosenOffer(choice, winner);
        return chosen ? { ...winner, seller: chosen.seller } : winner;
      },
      execute,
      beforeExecute() {
        if (!sessionAccess.valid()) return stop();
        manager.checkBeforeExternalExecution(nodeId);
        questionSent(model?.dispatch);
      },
    });
  };
}
