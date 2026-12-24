// Exposes a buyer's own loopback endpoint and startup policy without exposing its bearer token.
import { LOCALHOST, ROUTES } from '@gyblos/config';
import { chainForMint } from '@gyblos/config/chain';
import {
  DEVNET_USDC,
  MAINNET_USDC,
  type SolanaNetwork,
} from '@gyblos/config/network';
import type { BuyerSessionPolicy } from '@gyblos/node/session-policy';
import type { SessionSettlement } from '@gyblos/protocol/payment-session';

import { PAID_BUYER } from './constants';

export function ownedChat(
  model: string,
  maxTokens: number,
  maxAtomic: string,
  endpoint: string,
  token?: string,
  session?: BuyerSessionPolicy & {
    settle?: () => Promise<
      Pick<SessionSettlement, 'chargedAtomic' | 'refundedAtomic'> | undefined
    >;
  },
) {
  const url = new URL(endpoint);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== LOCALHOST ||
    url.pathname !== ROUTES.inference ||
    !url.port ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  )
    throw new Error('Invalid local endpoint');
  const request: typeof fetch = async (_input, init) => {
    const headers = new Headers(init?.headers);
    if (token)
      headers.set('authorization', `${PAID_BUYER.authScheme} ${token}`);
    return fetch(endpoint, { ...init, headers, redirect: 'error' });
  };
  return {
    model,
    maxTokens,
    maxAtomic,
    request,
    ...(session ? { session } : {}),
  };
}
export type OwnedChat = ReturnType<typeof ownedChat> & {
  automatic?: boolean;
  network?: SolanaNetwork;
  usdc?: boolean;
  stop?: () => boolean;
};
export function paidChatMode(mint: string) {
  return {
    automatic: true,
    network: chainForMint(mint).network,
    usdc: mint === DEVNET_USDC || mint === MAINNET_USDC,
  };
}
