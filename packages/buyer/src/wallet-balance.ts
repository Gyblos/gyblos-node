import type { IncomingMessage, ServerResponse } from 'node:http';

import { HTTP_STATUS } from '@gyblos/config';
import type { RpcFetch } from '@gyblos/node/request-timing';
import {
  BUYER_API,
  type BuyerApiPolicy,
  type BuyerWalletBalance,
} from '@gyblos/protocol/buyer-api';

import { replyJson } from './chat-errors';
import { matchesPolicy } from './policy-request';

export type ReadWalletBalance = () => Promise<BuyerWalletBalance>;

export function walletBalanceReader(
  { buyer, rpcUrl, mint }: { buyer: string; rpcUrl: string; mint: string },
  rpcFetch?: RpcFetch,
): ReadWalletBalance {
  return async () => {
    const { buyerSolBalance, buyerUsdcBalance } =
      await import('@gyblos/node/buyer-funding');
    const [balanceAtomic, solLamports] = await Promise.all([
      buyerUsdcBalance(buyer, rpcUrl, mint, rpcFetch),
      buyerSolBalance(buyer, rpcUrl, mint, rpcFetch),
    ]);
    return { balanceAtomic, solLamports };
  };
}

export async function walletBalanceRequest(
  request: IncomingMessage,
  response: ServerResponse,
  policy: BuyerApiPolicy | undefined,
  read: ReadWalletBalance | undefined,
) {
  response.setHeader('cache-control', 'no-store');
  if (!read || !policy || request.headers.origin !== undefined)
    response.writeHead(HTTP_STATUS.forbidden).end();
  else if (request.method !== 'GET')
    response.writeHead(HTTP_STATUS.badRequest).end();
  else if (!matchesPolicy(request, policy))
    response.writeHead(BUYER_API.POLICY_CHANGED_STATUS).end();
  else replyJson(response, await read());
}
