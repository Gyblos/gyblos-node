import { randomBytes } from 'node:crypto';

import { ownedChat } from '@gyblos/buyer/chat-owned';
import { FREE_BUYER_CODES } from '@gyblos/buyer/constants';
import { FreeBuyerError } from '@gyblos/buyer/free-chat';
import {
  executeSelectedBuyerFree,
  type FreeWinner,
} from '@gyblos/buyer/free-execution';
import { selectWinner } from '@gyblos/buyer/free-selection';
import type { BuyerExecutionFactory } from '@gyblos/buyer/free-startup';
import { estimatedInputTokens } from '@gyblos/buyer/input-size';
import { questionNeeds } from '@gyblos/buyer/option-needs';
import { executeWelcome } from '@gyblos/buyer/welcome-execution';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { withinPriceCeilingsV2 } from '@gyblos/core/pricing-v2';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-paid-error';
import { nodeKeySigner } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { ModelSelection } from '@gyblos/protocol/control-types';

import { ERRORS, HOST, LIMITS } from '../constants';
import type { FreeNode } from '../contract';
import type { Offer } from './catalog';
import type { sharedPromotions } from './promotions';

type Promotions = ReturnType<typeof sharedPromotions>;

type Context = Parameters<BuyerExecutionFactory>[0];
type Run = Awaited<ReturnType<BuyerExecutionFactory>>['execute'];
function busy(): never {
  throw new FreeBuyerError(FREE_BUYER_CODES.BUSY);
}
function executionError(
  error: unknown,
  node: string,
  signal: AbortSignal,
): never {
  if (
    error instanceof UnsentSellerBusyError &&
    error.nodeId === node &&
    !error.unreached &&
    !signal.aborted
  )
    return busy();
  throw error;
}
function stop(): never {
  throw Error(ERRORS.UNAVAILABLE);
}
function check(winner: FreeWinner, row: Offer, maximum: number) {
  const { offer } = winner.quote;
  const { selection, prices } = offer;
  if (
    winner.nodeId !== row.node ||
    offer.nodeId !== row.node ||
    selection.modelId !== row.id ||
    selection.quantization !== row.quantization ||
    selection.variant !== row.variant ||
    BigInt(offer.maxAtomic) > BigInt(maximum)
  )
    return stop();
  if (
    !row.trial &&
    (offer.maxAtomic !== HOST.zero ||
      prices.inputAtomicPerMtok !== HOST.zero ||
      prices.outputAtomicPerMtok !== HOST.zero)
  )
    return stop();
  if (
    row.trial &&
    (offer.maxAtomic === HOST.zero ||
      !withinPriceCeilingsV2(prices, row.priceCeilings) ||
      (prices.inputAtomicPerMtok === HOST.zero &&
        prices.outputAtomicPerMtok === HOST.zero) ||
      !WELCOME_NODES.some(
        (allowed) => allowed.node === row.node && allowed.id === row.id,
      ))
  )
    return stop();
  return winner;
}
function selectedOffer(offers: Offer[], selection: ModelSelection) {
  return (
    offers.find(
      (row) =>
        row.id === selection.modelId &&
        row.variant === selection.variant &&
        row.quantization === selection.quantization,
    ) ?? stop()
  );
}

function run(
  ctx: Context,
  list: () => Promise<Offer[]>,
  promotions?: Promotions,
): Run {
  return async (input, signal, onDelta, route) => {
    const { role, prepared, endpoint, relayOnly, dependencies, sessionAccess } =
      ctx;
    if (!route || role.role !== P2P_ROLES.BUYER || !sessionAccess?.valid())
      return stop();
    const balance = promotions?.take(
      route.dispatch?.ownerQueueId,
      route.selection.modelId,
    );
    const row = selectedOffer(await list(), route.selection);
    const { buyer } = role;
    const beforeExecute = () => {
      signal.throwIfAborted();
      if (!sessionAccess.valid()) stop();
    };
    async function select(available: number) {
      if (!route) return stop();
      const cap = Math.min(available, HOST.grantCap);
      const options = { endpoint, relayOnly, buyer };
      const winner = await selectWinner(
        prepared,
        row.trial ? options : { ...options, onPinnedBusy: busy },
        new Set(),
        signal,
        {
          ...prepared.config.request,
          selection: route.selection,
          maxTokens: Math.min(route.maxTokens, input.maxTokens),
          maxAtomic: String(cap),
          priceCeilings: row.priceCeilings,
          inputTokens: estimatedInputTokens(input),
          ...questionNeeds(input),
        },
        { pinnedNodeId: row.node, previousSeller: row.node, open: true },
      );
      return check(winner, row, cap);
    }
    if (promotions && !!balance !== row.trial) return stop();
    if (!row.trial) {
      const winner = await select(0);
      return (
        (await executeSelectedBuyerFree(
          input,
          dependencies,
          winner,
          signal,
          onDelta,
          beforeExecute,
        ).catch((error: unknown) => executionError(error, row.node, signal))) ??
        stop()
      );
    }
    const available = promotions
      ? balance && (async () => balance)
      : sessionAccess.welcome?.balance;
    if (!available) return stop();
    return executeWelcome({
      input,
      signal,
      onDelta,
      modelId: row.id,
      nodeId: row.node,
      select,
      balance: available,
      execute: dependencies.execute,
      sign: await nodeKeySigner(P2P_ROLES.BUYER),
      beforeExecute,
      turn: async () => false,
      resendAfterSend: false,
    });
  };
}
export function freePolicy(config: Context['prepared']['config']) {
  const { request } = config;
  return !(
    config.discovery?.paidAuto ||
    request.maxAtomic !== HOST.zero ||
    request.priceCeilings.inputAtomicPerMtok !== HOST.zero ||
    request.priceCeilings.outputAtomicPerMtok !== HOST.zero
  );
}
export function execution(
  nodes: FreeNode[],
  list: () => Promise<Offer[]>,
  promotions?: Promotions,
): BuyerExecutionFactory {
  return async (ctx) => {
    const config = ctx.prepared.config;
    const { request } = config;
    if (!ctx.sessionAccess || !freePolicy(config)) return stop();
    config.models = nodes.map((item) => ({
      id: item.id,
      aliases: [],
      selection: {
        modelId: item.id,
        variant: item.variant,
        quantization: item.quantization,
      },
      maxTokens: LIMITS.tokens,
    }));
    const token = randomBytes(LIMITS.secret).toString('hex');
    return {
      token,
      execute: run(ctx, list, promotions),
      parallel: 1,
      requestMs: LIMITS.cliTimeout,
      chat: (url) =>
        ownedChat(
          request.selection.modelId,
          LIMITS.tokens,
          HOST.zero,
          url,
          token,
        ),
      close: async () => {},
    };
  };
}
