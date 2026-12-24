// Authenticated local-buyer metadata and process-policy binding; no wallet initialization.
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS, ROUTES } from '@gyblos/config';
import type { RpcFetch } from '@gyblos/node/request-timing';
import type { RoleConfig } from '@gyblos/node/roles';
import {
  BUYER_API,
  parseBuyerApiPolicy,
  type BuyerApiPolicy,
} from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import {
  inspectChannelRequest,
  prepareChannelRequest,
  type InspectBuyerChannel,
  type PrepareBuyerChannel,
} from './channel-eligibility-http';
import { CHAT_ROUTES } from './constants';
import { hasEmptyBody, matchesPolicy } from './policy-request';
import { cancelQueuedRequest, type QueuedChats } from './queued-cancellation';
import type { BuyerSelectionConfig } from './selection-config';
import {
  walletBalanceReader,
  walletBalanceRequest,
  type ReadWalletBalance,
} from './wallet-balance';

export interface BuyerDesktopOptions {
  inspectChannel?: InspectBuyerChannel;
  prepareChannel?: PrepareBuyerChannel;
  readBalance?: ReadWalletBalance;
  token?: string;
  reconcilePool?: () => Promise<void>;
  preparePaidChat?: () => Promise<void>;
  onSellerWait?: (queueId: string, busy: boolean) => void;
  desktopPolicy?: Pick<
    BuyerApiPolicy,
    | 'network'
    | 'mint'
    | 'payer'
    | 'maxAtomic'
    | 'depositAtomic'
    | 'lifetimeMs'
    | 'renewalBudgetAtomic'
    | 'automaticChannels'
    | 'paidAuto'
    | 'autoPrices'
    | 'autoRoutes'
  >;
}
type OwnerPorts = Pick<
  BuyerDesktopOptions,
  'inspectChannel' | 'prepareChannel' | 'readBalance'
>;
export function configuredBuyerAccess(
  request: BuyerSelectionConfig['request'],
  role: RoleConfig | undefined,
  token: string | undefined,
  session?: BuyerSelectionConfig['session'],
  config?: Pick<
    BuyerSelectionConfig,
    'discovery' | 'identity' | 'models' | 'sellers' | 'pinnedNodeId'
  >,
  rpcFetch?: RpcFetch,
): BuyerDesktopOptions {
  return {
    token,
    readBalance:
      token && role?.role === P2P_ROLES.BUYER
        ? walletBalanceReader(role, rpcFetch)
        : undefined,
    desktopPolicy:
      token && role?.role === P2P_ROLES.BUYER
        ? {
            ...(session && {
              depositAtomic: session.depositAtomic,
              lifetimeMs: session.lifetimeMs,
              ...(session.renewalBudgetAtomic !== undefined && {
                renewalBudgetAtomic: session.renewalBudgetAtomic,
              }),
              ...(session.automaticChannels === false && {
                automaticChannels: false,
              }),
            }),
            ...(config?.discovery?.open &&
              config.identity &&
              !config.pinnedNodeId &&
              !config.sellers.length && {
                autoPrices: request.priceCeilings,
                autoRoutes: config.models?.map(
                  ({ id, selection, maxTokens }) => ({
                    id,
                    modelId: selection.modelId,
                    maxTokens,
                  }),
                ) ?? [
                  {
                    id: request.selection.modelId,
                    modelId: request.selection.modelId,
                    maxTokens: request.maxTokens,
                  },
                ],
                ...(config.discovery.paidAuto && { paidAuto: true }),
              }),
            network: request.network,
            mint: request.asset,
            payer: role.buyer,
            maxAtomic: request.maxAtomic,
          }
        : undefined,
  };
}
export function desktopApiPolicy(
  options: BuyerDesktopOptions,
  settings: { selection: { modelId: string }; maxTokens: number },
) {
  return options.desktopPolicy && options.token !== undefined
    ? parseBuyerApiPolicy({
        ...options.desktopPolicy,
        model: settings.selection.modelId,
        maxTokens: settings.maxTokens,
        version: BUYER_API.VERSION,
        policyId: randomUUID(),
      })
    : undefined;
}
function metadataRequest(
  request: IncomingMessage,
  response: ServerResponse,
  policy: BuyerApiPolicy | undefined,
  authenticated: boolean,
  owner: boolean,
  preparePaidChat: boolean,
  reconcilePool: boolean,
) {
  if (!authenticated || request.headers.origin !== undefined) return false;
  const path = request.url?.split('?')[0];
  if (request.method === 'GET' && path === BUYER_API.STATUS_PATH && policy) {
    if (!owner) {
      response.writeHead(HTTP_STATUS.forbidden).end();
      return true;
    }
    response
      .writeHead(HTTP_STATUS.ok, {
        'content-type': 'application/json',
        'cache-control': 'no-store',
        [BUYER_API.CANCEL_QUEUED_HEADER]: BUYER_API.CANCEL_QUEUED_PATH,
        ...(reconcilePool && {
          [BUYER_API.RECONCILE_POOL_HEADER]: BUYER_API.RECONCILE_POOL_PATH,
        }),
        ...(preparePaidChat && {
          [BUYER_API.PAID_PREPARATION_HEADER]: BUYER_API.PAID_PREPARATION_PATH,
        }),
      })
      .end(JSON.stringify(policy));
    return true;
  }
  if (
    request.method === 'POST' &&
    (path === ROUTES.inference ||
      path === CHAT_ROUTES.messages ||
      path === BUYER_API.CHAT_PATH ||
      path === BUYER_API.CHANNEL_CHAT_PATH) &&
    (path === BUYER_API.CHANNEL_CHAT_PATH ||
      path === BUYER_API.CHAT_PATH ||
      request.headers['if-match'] !== undefined) &&
    (!policy || (!owner && !matchesPolicy(request, policy)))
  ) {
    response
      .writeHead(BUYER_API.POLICY_CHANGED_STATUS, {
        'content-type': 'application/json',
      })
      .end(
        JSON.stringify({
          error: {
            code: BUYER_API.POLICY_CHANGED_CODE,
            [BUYER_API.NEVER_SENT_FIELD]: true,
          },
        }),
      );
    return true;
  }
  return false;
}
// This route accepts no prompt or seller and cannot select an offer, open a channel or run inference.
async function prepareRequest(
  request: IncomingMessage,
  response: ServerResponse,
  policy: BuyerApiPolicy | undefined,
  owner: boolean,
  prepare: (() => Promise<void>) | undefined,
) {
  response.setHeader('cache-control', 'no-store');
  if (
    !owner ||
    request.headers.origin !== undefined ||
    !policy ||
    (policy.maxAtomic === '0' &&
      request.url !== BUYER_API.RECONCILE_POOL_PATH) ||
    !prepare
  ) {
    response.writeHead(HTTP_STATUS.forbidden).end();
    return;
  }
  if (request.method !== 'POST' || !hasEmptyBody(request)) {
    response.shouldKeepAlive = false;
    response.writeHead(HTTP_STATUS.badRequest).end();
    return;
  }
  if (!matchesPolicy(request, policy)) {
    response.writeHead(BUYER_API.POLICY_CHANGED_STATUS).end();
    return;
  }
  try {
    await prepare();
    if (!response.destroyed) response.writeHead(HTTP_STATUS.noContent).end();
  } catch {
    if (!response.destroyed)
      response.writeHead(HTTP_STATUS.serviceUnavailable).end();
  }
}
async function ownerRequest(
  request: IncomingMessage,
  response: ServerResponse,
  policy: BuyerApiPolicy | undefined,
  live: boolean,
  { inspectChannel, prepareChannel, readBalance }: OwnerPorts,
): Promise<boolean> {
  if (request.url === BUYER_API.BALANCE_PATH) {
    await walletBalanceRequest(
      request,
      response,
      policy,
      live ? readBalance : undefined,
    );
    return true;
  }
  if (request.url === BUYER_API.CHANNEL_PREPARE_PATH) {
    await prepareChannelRequest(
      request,
      response,
      policy,
      live ? prepareChannel : undefined,
    );
    return true;
  }
  if (request.url !== BUYER_API.CHANNEL_ELIGIBILITY_PATH) return false;
  await inspectChannelRequest(
    request,
    response,
    policy,
    live ? inspectChannel : undefined,
  );
  return true;
}
export function createDesktopApi(
  policy: BuyerApiPolicy | undefined,
  authenticated: boolean,
  {
    preparePaidChat,
    reconcilePool,
    inspectChannel,
    prepareChannel,
    readBalance,
    onSellerWait,
  }: Pick<
    BuyerDesktopOptions,
    'preparePaidChat' | 'reconcilePool' | 'onSellerWait'
  > &
    OwnerPorts = {},
) {
  const pending: QueuedChats = new Map();
  return {
    pending,
    onSellerWait,
    async handled(
      request: IncomingMessage,
      response: ServerResponse,
      owner: boolean,
    ) {
      if (
        cancelQueuedRequest(
          request,
          response,
          authenticated && owner,
          policy,
          pending,
        )
      )
        return true;
      if (
        await ownerRequest(request, response, policy, authenticated && owner, {
          inspectChannel,
          prepareChannel,
          readBalance,
        })
      )
        return true;
      const reconcile = request.url === BUYER_API.RECONCILE_POOL_PATH;
      if (reconcile || request.url === BUYER_API.PAID_PREPARATION_PATH) {
        await prepareRequest(
          request,
          response,
          policy,
          authenticated && owner,
          reconcile ? reconcilePool : preparePaidChat,
        );
        return true;
      }
      return metadataRequest(
        request,
        response,
        policy,
        authenticated,
        owner,
        !!preparePaidChat && owner,
        !!reconcilePool && owner,
      );
    },
    accepts(request: IncomingMessage, json: boolean) {
      const path = request.url?.split('?')[0];
      return (
        request.method === 'POST' &&
        request.headers.origin === undefined &&
        json &&
        (path === ROUTES.inference ||
          ((path === BUYER_API.CHAT_PATH ||
            path === BUYER_API.CHANNEL_CHAT_PATH) &&
            policy !== undefined &&
            authenticated))
      );
    },
  };
}
