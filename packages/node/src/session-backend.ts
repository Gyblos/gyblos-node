import type { merchantSessionPathsIn } from '@gyblos/config/home-payments';
import {
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import type { StartChannelWork } from './buyer-channel-prepare';
import type { Current, State } from './buyer-session';
import { bounded } from './operation';
import { loadRole, roleSigner } from './roles';

// Financial startup ports shared by node hosts and adapter construction without duplicate definitions.
export type {
  BatchBuyerBackend as BuyerSessionBackend,
  BatchSellerBackend as SellerSessionBackend,
} from '@gyblos/payments-upto/batch-session';

export interface RechargeState {
  running?: {
    answered: Promise<void>;
    telling?: Promise<void>;
    ended: Promise<void>;
    waitUntil?: number;
    stop(): void;
  };
  paused?: { channelId: string | null; until: number };
}
export interface ChannelRecharger {
  afterAnswer<Remote extends BatchDestination>(
    state: State<Remote>,
    opened: Current<Remote>,
    quote: SignedOfferV2,
  ): void;
  forQuestion<Remote extends BatchDestination>(
    state: State<Remote>,
    opened: Current<Remote>,
    quote: SignedOfferV2,
    signal: AbortSignal,
    start: StartChannelWork,
  ): Promise<void>;
  stop<Remote extends BatchDestination>(state: State<Remote>): Promise<void>;
}

export function getBackend<Remote extends BatchDestination>(
  state: State<Remote>,
  signal: AbortSignal,
  start: StartChannelWork,
) {
  if (!state.backend) {
    const pending = start(() => state.options.backend());
    state.backend = pending;
    void pending.catch(() => {
      if (state.backend === pending) state.backend = undefined;
    });
  }
  return bounded(state.backend, signal);
}

export { recoverBuyerOpening, recordOpened } from './buyer-opening-retry';
type MerchantStorage = ReturnType<typeof merchantSessionPathsIn>;

export async function merchantBuyerBackend(
  { home, paths }: MerchantStorage,
  terms: PaymentSessionTerms,
) {
  const role = await loadRole(P2P_ROLES.BUYER, home);
  if (
    role.role !== P2P_ROLES.BUYER ||
    role.nodeId !== terms.buyerNodeId ||
    role.buyer !== terms.buyer ||
    role.mint !== terms.mint
  )
    return sessionFail(SESSION_CODES.BINDING);
  return openBatchBuyerBackend({
    paths,
    rpcUrl: role.rpcUrl,
    payer: await roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER, home),
  });
}
export async function merchantSellerBackend(
  { home, paths }: MerchantStorage,
  terms: PaymentSessionTerms,
) {
  const role = await loadRole(P2P_ROLES.SELLER, home);
  if (
    role.role !== P2P_ROLES.SELLER ||
    role.nodeId !== terms.sellerNodeId ||
    role.owner !== terms.owner ||
    role.payTo !== terms.payTo ||
    role.mint !== terms.mint ||
    role.facilitator !== terms.feePayer ||
    role.authorizer !== terms.authorizer
  )
    return sessionFail(SESSION_CODES.BINDING);
  return openBatchSellerBackend({
    paths,
    rpcUrl: role.rpcUrl,
    feePayer: await roleSigner(P2P_ROLES.SELLER, 'facilitator', home),
    authorizer: await roleSigner(P2P_ROLES.SELLER, 'authorizer', home),
  });
}
