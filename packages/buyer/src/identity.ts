// Composes opt-in identity verification for buyer admission; discovery and seller claims supply no trust.
// Storage faults abort the whole request, while normal registry refusals only exclude that identity.
import { chainForCaip2 } from '@gyblos/config/chain';
import type { HomeEnvironment } from '@gyblos/config/home';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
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
export async function verifyBuyerIdentity(
  verifier: BuyerIdentityVerifier | undefined,
  seller: StaticControlSeller,
  signal?: AbortSignal,
) {
  if (!verifier) return true;
  try {
    return (await verifier.verify(seller, signal)).ok;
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
  return {
    verifyIdentity: (seller: StaticControlSeller, signal?: AbortSignal) =>
      verifyBuyerIdentity(verifier, seller, signal),
    refreshIdentity: verifier?.refresh
      ? (seller: StaticControlSeller, signal?: AbortSignal) =>
          verifier.refresh!(seller, signal)
      : undefined,
    verifyIdentities: (
      sellers: readonly StaticControlSeller[],
      signal?: AbortSignal,
      onDecision?: (accepted: boolean) => Promise<void>,
    ) => verifyBuyerIdentityBatch(verifier, sellers, signal, onDecision),
  };
}
export async function verifyBuyerIdentityBatch(
  verifier: BuyerIdentityVerifier | undefined,
  sellers: readonly StaticControlSeller[],
  signal?: AbortSignal,
  onDecision?: (accepted: boolean) => Promise<void>,
) {
  if (!verifier) return sellers.map(() => true);
  try {
    if (!verifier.verifyBatch) {
      const trusted: boolean[] = [];
      for (const seller of sellers) {
        signal?.throwIfAborted();
        const { ok } = await verifier.verify(seller, signal);
        trusted.push(ok);
        await onDecision?.(ok);
        signal?.throwIfAborted();
      }
      return trusted;
    }
    const decisions = await verifier.verifyBatch(sellers, signal, onDecision);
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
