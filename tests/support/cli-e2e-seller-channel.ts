import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import {
  BATCH_SETTLEMENT_SCHEME,
  toFacilitatorSvmSigner,
  type BatchChannelConfig,
  type BatchVoucher,
} from '@x402/svm';
import { InMemoryBatchPendingSettlementStore } from '@x402/svm/batch-settlement/facilitator';

import { UPTO_CHANNEL_SETTINGS } from '@gyblos/config';
import type { HomeEnvironment } from '@gyblos/config/home';
import {
  batchSellerBuyerPaths,
  batchSellerPathsIn,
} from '@gyblos/config/home-payments';
import { roleSigner } from '@gyblos/node/roles';
import {
  batchFacilitatorFor,
  openBatchSellerBackend,
} from '@gyblos/payments-upto/batch-session';
import { rateLimitedFacilitatorRpc } from '@gyblos/payments-upto/rpc-rate-limit';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import {
  PaymentSessionError,
  SESSION_CODES,
  type PaymentSessionTerms,
  type SessionSettlement,
} from '@gyblos/protocol/payment-session';

import { CLI_E2E_FINALITY_MS, CLI_E2E_RETRY_MS } from './cli-e2e-constants';

interface SellerJournal {
  terms: PaymentSessionTerms;
  channelId: string;
  state: string;
  cumulativeAtomic: string;
  requests: Record<string, unknown>;
  opening: { channelConfig: BatchChannelConfig } | null;
  voucher: BatchVoucher | null;
  settlement: SessionSettlement | null;
}

async function journalPaths(environment: HomeEnvironment) {
  const paths = batchSellerPathsIn(environment);
  const [buyerNodeId, ...others] = await readdir(paths.children);
  assert.ok(buyerNodeId);
  assert.deepEqual(others, []);
  return batchSellerBuyerPaths(paths, buyerNodeId);
}

export async function cliE2eSellerJournal(environment: HomeEnvironment) {
  const text = await readFile((await journalPaths(environment)).state, 'utf8');
  const journal: SellerJournal = JSON.parse(text);
  return journal;
}

export async function cliE2eSellerClaim(
  environment: HomeEnvironment,
  rpcUrl: string,
) {
  const journal = await cliE2eSellerJournal(environment);
  assert.ok(journal.opening && journal.voucher);
  const { terms } = journal;
  const [namespace, reference] = terms.network.split(':');
  assert.ok(namespace && reference);
  const feePayer = await roleSigner(
    P2P_ROLES.SELLER,
    'facilitator',
    environment,
  );
  const facilitator = await batchFacilitatorFor(
    toFacilitatorSvmSigner(feePayer, rateLimitedFacilitatorRpc(rpcUrl)),
    terms,
  )(new InMemoryBatchPendingSettlementStore(), undefined);
  const requirements = {
    scheme: BATCH_SETTLEMENT_SCHEME,
    network: `${namespace}:${reference}` as const,
    asset: terms.mint,
    amount: '0',
    payTo: terms.payTo,
    maxTimeoutSeconds: UPTO_CHANNEL_SETTINGS.maxTimeoutSeconds,
    extra: {
      feePayer: terms.feePayer,
      receiverAuthorizer: terms.authorizer,
      tokenProgram: UPTO_CHANNEL_SETTINGS.tokenProgram,
      withdrawDelay: terms.withdrawDelaySeconds,
      splits: paymentSplits(terms),
    },
  };
  const response = await facilitator.settle(
    {
      x402Version: 2,
      accepted: requirements,
      payload: {
        type: 'claim',
        claims: [
          {
            channelId: journal.channelId,
            channelConfig: journal.opening.channelConfig,
            voucher: journal.voucher,
          },
        ],
      },
    },
    requirements,
  );
  assert.equal(response.success, true, JSON.stringify(response));
  return {
    channelId: journal.channelId,
    accepts: response.extra?.accepts,
  };
}

export async function cliE2eSellerClose(
  environment: HomeEnvironment,
  rpcUrl: string,
) {
  const journal = await cliE2eSellerJournal(environment);
  const session = await openBatchSellerBackend({
    paths: await journalPaths(environment),
    rpcUrl,
    feePayer: await roleSigner(P2P_ROLES.SELLER, 'facilitator', environment),
    authorizer: await roleSigner(P2P_ROLES.SELLER, 'authorizer', environment),
  }).create(journal.terms);
  try {
    const deadline = Date.now() + 2 * CLI_E2E_FINALITY_MS;
    for (;;)
      try {
        return await session.close();
      } catch (error) {
        const pending =
          error instanceof PaymentSessionError &&
          error.code === SESSION_CODES.UNVERIFIED;
        if (!pending || Date.now() > deadline) throw error;
        await delay(CLI_E2E_RETRY_MS);
      }
  } finally {
    await session.dispose();
  }
}
