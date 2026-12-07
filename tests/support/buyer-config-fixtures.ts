import { mkdir } from 'node:fs/promises';

import { createSignableMessage, generateKeyPairSigner } from '@solana/kit';

import { FILE_MODES, rolePathIn } from '@gyblos/config';
import type { buildBuyerInit } from '@gyblos/node/buyer-init';
import {
  CONTROL_RECORD_VERSION,
  P2P_ROLES,
  PROMO_CODE,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';
import type { SignedPublicV2 } from '@gyblos/protocol/control-types';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import type { Signer } from '@gyblos/protocol/signing';

import { home, owner, sellerNodeId } from './buyer-init';

export async function promoCode() {
  const key = await generateKeyPairSigner();
  const signer: Signer = async (bytes) => {
    const signatures = await key.signMessages([createSignableMessage(bytes)]);
    return signatures[0]![key.address]!;
  };
  return signPromoCode(
    {
      version: PROMO_CODE.version,
      owner: key.address,
      nonce: 'ef'.repeat(PROMO_CODE.nonceBytes),
      expiresAt: 1_900_000_000_000,
      discountBps: 10000,
    },
    signer,
  );
}

export async function legacyHome() {
  const fixture = await home();
  await mkdir(rolePathIn(fixture.environment, P2P_ROLES.BUYER, ''), {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  return fixture;
}

export function legacyDocument(
  base: ReturnType<typeof buildBuyerInit>,
  session: unknown,
  code: string,
) {
  return {
    ...base,
    pinnedNodeId: sellerNodeId,
    promoCode: code,
    failover: 'safe',
    quoteWindowMs: 500,
    routing: {
      onBusy: 'reroute',
      allowPinnedFallback: true,
      allowHigherPriceFallback: true,
      queueWaitMs: 1000,
    },
    models: [
      {
        id: base.request.selection.modelId,
        selection: base.request.selection,
        maxTokens: 64,
      },
    ],
    identity: { rpcUrl: base.identity.rpcUrl, reuseMs: 0 },
    session,
  };
}

export function signedWithdrawal(): SignedPublicV2 {
  return {
    record: {
      schemaVersion: CONTROL_RECORD_VERSION,
      kind: PUBLIC_RECORD_KINDS.WITHDRAWAL,
      owner,
      nodeId: sellerNodeId,
      sequence: 7,
      issuedAt: 1_800_000_000_000,
      expiresAt: 1_800_000_060_000,
      catalogDigest: 'f'.repeat(64),
    },
    signature: 'ab'.repeat(64),
  };
}
