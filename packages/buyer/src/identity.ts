// Composes opt-in identity verification for buyer admission; discovery and seller claims supply no trust.
// Storage faults abort the whole request, while normal registry refusals only exclude that identity.
import { chainForCaip2 } from '@gyblos/config/chain';
import type { HomeEnvironment } from '@gyblos/config/home';
import {
  unansweredIdentity,
  type IdentityPolicyDecision,
} from '@gyblos/core/identity-policy';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import {
  identityRetries,
  type IdentityRetries,
} from '@gyblos/node/identity-retry';
import {
  openBuyerIdentityVerifier,
  type BuyerIdentityVerifier,
} from '@gyblos/node/identity-verifier';

import { BUYER_SELECTION_CODES } from './constants';
import {
  BuyerSelectionError,
  type BuyerSelectionConfig,
  type StaticControlSeller,
} from './selection-config';

export async function prepareBuyerIdentity(
  environment: HomeEnvironment,
  config: BuyerSelectionConfig,
) {
  if (!config.identity) return undefined;
  const chain = chainForCaip2(config.request.network);
  if (!chain) throw new BuyerSelectionError(BUYER_SELECTION_CODES.IDENTITY);
  return openBuyerIdentityVerifier(
    environment,
    config.identity.rpcUrl,
    config.discovery?.open
      ? {
          configuredNodeIds: config.sellers.map((seller) => seller.nodeId),
        }
      : undefined,
    {
      chain,
      ...(config.identity.reuseMs === undefined
        ? {}
        : { freshLookupMs: config.identity.reuseMs }),
    },
  );
}
interface VerificationWatch {
  retries?: IdentityRetries;
  note?: (
    seller: StaticControlSeller,
    decision: IdentityPolicyDecision,
  ) => void;
}
export async function verifyBuyerIdentity(
  verifier: BuyerIdentityVerifier | undefined,
  seller: StaticControlSeller,
  signal?: AbortSignal,
  { retries, note }: VerificationWatch = {},
) {
  if (!verifier) return true;
  try {
    const decision = await verifier.verify(seller, signal, retries);
    note?.(seller, decision);
    return decision.ok;
  } catch (error) {
    if (
      error instanceof NodeError &&
      error.code === NODE_ERROR_CODES.IDENTITY_STATE_UNAVAILABLE
    )
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.IDENTITY_STATE);
    throw error;
  }
}

export function buyerIdentityVerification(
  verifier: BuyerIdentityVerifier | undefined,
) {
  const unanswered = new Set<string>();
  const watch = {
    retries: identityRetries(),
    note: (
      { nodeId }: StaticControlSeller,
      decision: IdentityPolicyDecision,
    ) => {
      if (unansweredIdentity(decision)) unanswered.add(nodeId);
      else unanswered.delete(nodeId);
    },
  };
  return {
    unanswered,
    verifyIdentity: (seller: StaticControlSeller, signal?: AbortSignal) =>
      verifyBuyerIdentity(verifier, seller, signal, watch),
    refreshIdentity: verifier?.refresh
      ? (seller: StaticControlSeller, signal?: AbortSignal) =>
          verifier.refresh!(seller, signal)
      : undefined,
    verifyIdentities: (
      sellers: readonly StaticControlSeller[],
      signal?: AbortSignal,
      onDecision?: (accepted: boolean) => Promise<void>,
    ) => verifyBuyerIdentityBatch(verifier, sellers, signal, onDecision, watch),
  };
}
export async function verifyBuyerIdentityBatch(
  verifier: BuyerIdentityVerifier | undefined,
  sellers: readonly StaticControlSeller[],
  signal?: AbortSignal,
  onDecision?: (accepted: boolean) => Promise<void>,
  { retries, note }: VerificationWatch = {},
) {
  if (!verifier) return sellers.map(() => true);
  try {
    if (!verifier.verifyBatch) {
      const trusted: boolean[] = [];
      for (const seller of sellers) {
        signal?.throwIfAborted();
        const decision = await verifier.verify(seller, signal, retries);
        note?.(seller, decision);
        trusted.push(decision.ok);
        await onDecision?.(decision.ok);
        signal?.throwIfAborted();
      }
      return trusted;
    }
    let decided = 0;
    const decisions = await verifier.verifyBatch(
      sellers,
      signal,
      async (accepted, decision) => {
        note?.(sellers[decided++]!, decision);
        await onDecision?.(accepted);
      },
      retries,
    );
    return decisions.map((decision) => decision.ok);
  } catch (error) {
    if (
      error instanceof NodeError &&
      error.code === NODE_ERROR_CODES.IDENTITY_STATE_UNAVAILABLE
    )
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.IDENTITY_STATE);
    throw error;
  }
}

export function requireBuyerIdentity(
  config: BuyerSelectionConfig,
  verifier: BuyerIdentityVerifier | undefined,
) {
  if (config.identity && !verifier)
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.IDENTITY);
}
