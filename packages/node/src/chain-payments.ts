import type { KeyPairSigner } from '@solana/kit';

import { PROTOCOL_FEE, UPTO_CHANNEL_SETTINGS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { solanaChain, type SolanaChain } from '@gyblos/config/chain';
import type { SolanaNetwork } from '@gyblos/config/network';
import {
  createUptoRecipientAccounts,
  type UptoRecipientAccountsRpc,
} from '@gyblos/payments-upto';
import {
  openSellerRentReclaimer,
  SELLER_RENT_PHASES,
  type SellerRentReclaimer,
} from '@gyblos/payments-upto/batch-rent-reclaim';
import { rateLimitedSolanaRpc } from '@gyblos/payments-upto/rpc-rate-limit';
import { sellerRentDiagnostics } from '@gyblos/payments-upto/seller-rent-diagnostics';
import { startSellerRentReclaim } from '@gyblos/payments-upto/seller-rent-reclaim';
import { addSellerRentRecovery } from '@gyblos/payments-upto/seller-rent-state';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { PaymentDescription } from '@gyblos/protocol/payment';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';

import { GENESIS_READ_MS, NODE_ERROR_CODES } from './constants';
import { NodeError } from './errors';
import { roleSigner, type RoleConfig } from './roles';
import { sellerChainSessions } from './seller-session-chain';
import type { SellerSessionComposition } from './seller-session-directory';

// The chain the RPC serves; tests inject one so they never reach the network.
export type GenesisReader = (rpcUrl: string) => Promise<string>;
export const readGenesis: GenesisReader = async (rpcUrl) =>
  String(
    await rateLimitedSolanaRpc(rpcUrl)
      .getGenesisHash()
      .send({ abortSignal: AbortSignal.timeout(GENESIS_READ_MS) }),
  );

export function assertSellerPaymentTerms(
  terms: PaymentDescription,
  mint: string,
  chain: SolanaChain,
) {
  if (
    terms.network !== chain.caip2 ||
    terms.mint !== mint ||
    terms.protocolFeeBps !== PROTOCOL_FEE.bps ||
    terms.treasury !== chain.feeTreasury ||
    [terms.feePayer, terms.authorizer].includes(terms.payTo)
  )
    throw new NodeError(NODE_ERROR_CODES.SELLER_PAYMENT_DESCRIPTION_INVALID);
}

export interface SellerPayments {
  sessions: SellerSessionComposition;
  description: PaymentDescription;
  close(): Promise<void>;
}

interface SellerRentWiring {
  reclaimer?: SellerRentReclaimer;
  firstSweepMs?: number;
  sweepMs?: number;
}

function startSellerRent(
  target: { rpcUrl: string; feePayer: KeyPairSigner; network: string },
  diagnostics: DiagnosticSink | undefined,
  rent: SellerRentWiring,
) {
  const report = sellerRentDiagnostics(diagnostics);
  return startSellerRentReclaim({
    reclaimer:
      rent.reclaimer ??
      openSellerRentReclaimer({
        ...target,
        record: (recovery) => addSellerRentRecovery(process.env, recovery),
        report,
      }),
    failed: (error) => report({ phase: SELLER_RENT_PHASES.SWEEP, error }),
    firstSweepMs: rent.firstSweepMs,
    sweepMs: rent.sweepMs,
  });
}

export function sellerChainPayments(
  genesis: GenesisReader = readGenesis,
  rpc?: UptoRecipientAccountsRpc,
  rent: SellerRentWiring = {},
): (
  role: RoleConfig,
  context: {
    network: SolanaNetwork;
    maxSessions?: number;
    blockWindow?: number;
    diagnostics?: DiagnosticSink;
  },
) => Promise<SellerPayments> {
  return async (inputRole, context) => {
    const role = { ...inputRole };
    const chain = solanaChain(context.network);
    if (
      role.role !== P2P_ROLES.SELLER ||
      !role.payTo ||
      !role.facilitator ||
      !role.authorizer ||
      [role.facilitator, role.authorizer].includes(role.payTo)
    )
      throw new NodeError(NODE_ERROR_CODES.SELLER_PAYMENT_ROLE_MISSING);
    const served = await genesis(role.rpcUrl).catch(() => undefined);
    if (
      served !== chain.genesis ||
      (!chain.anyMint && role.mint !== chain.usdc)
    )
      throw new NodeError(NODE_ERROR_CODES.SELLER_PAYMENT_NETWORK_MISMATCH);
    const feePayer = await roleSigner(P2P_ROLES.SELLER, 'facilitator');
    const authorizer = await roleSigner(P2P_ROLES.SELLER, 'authorizer');
    if (
      feePayer.address !== role.facilitator ||
      authorizer.address !== role.authorizer
    )
      throw new NodeError(NODE_ERROR_CODES.SELLER_PAYMENT_DESCRIPTION_INVALID);
    const recipients = createUptoRecipientAccounts(
      rpc ?? rateLimitedSolanaRpc(role.rpcUrl),
      {
        feePayer,
        mint: role.mint,
        tokenProgram: UPTO_CHANNEL_SETTINGS.tokenProgram,
        owners: [role.payTo, chain.feeTreasury, feePayer.address],
      },
    );
    await recipients.ensure().catch(() => {
      throw new NodeError(NODE_ERROR_CODES.SELLER_PAYMENT_ACCOUNTS_UNAVAILABLE);
    });
    const sessions = await sellerChainSessions({
      environment: process.env,
      rpcUrl: role.rpcUrl,
      feePayer,
      authorizer,
      maxSessions: context.maxSessions ?? BATCH_SESSION_DEFAULTS.maxSessions,
      blockWindow: context.blockWindow,
    });
    const rentReclaim = startSellerRent(
      { rpcUrl: role.rpcUrl, feePayer, network: chain.caip2 },
      context.diagnostics,
      rent,
    );
    return {
      sessions,
      description: {
        network: chain.caip2,
        mint: role.mint,
        payTo: role.payTo,
        feePayer: role.facilitator,
        authorizer: role.authorizer,
        protocolFeeBps: PROTOCOL_FEE.bps,
        treasury: chain.feeTreasury,
      },
      close: async () => {
        await rentReclaim.close();
        await sessions.registry.dispose();
      },
    };
  };
}
