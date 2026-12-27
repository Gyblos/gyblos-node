import type { merchantSessionPathsIn } from '@gyblos/config/home-payments';
import {
  openBatchBuyerBackend,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import { loadRole, roleSigner } from './roles';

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
