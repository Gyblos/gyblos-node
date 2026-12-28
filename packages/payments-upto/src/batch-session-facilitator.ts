// Composes the pinned batch SDK with durable pending operations and a reconstructed receiver binding.
// No rent-cleanup worker or network process starts here; the host supplies its chain signer.
import {
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';
import type { FacilitatorSvmSigner } from '@x402/svm';
import {
  BatchSvmScheme,
  InMemoryBatchChannelStorage,
} from '@x402/svm/batch-settlement/facilitator';
import { UPTO_CHANNEL_ACCOUNT, UPTO_PROGRAM } from 'x402-upto-metered';

import { UPTO_CHANNEL_SETTINGS } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  PAYMENT_TRANSACTION_LIMITS,
  PAYMENT_TRANSACTION_PRICING,
} from '@gyblos/config/payment-fees';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

import { requirementsFor } from './batch-session-checks';
import type {
  BatchFacilitator,
  BatchSellerOptions,
} from './batch-session-types';
import { channelIn, graceEndsAt, settledForGood } from './channel-account';
import { CHANNEL_ACCOUNT } from './constants';

const { OPEN, CLOSING } = UPTO_CHANNEL_ACCOUNT.statuses;

type Sending = (transaction: string) => Promise<void>;

function recordingSigner(
  signer: FacilitatorSvmSigner,
  sending: Sending,
): FacilitatorSvmSigner {
  return {
    ...signer,
    async sendTransaction(wire, network) {
      const transaction = getTransactionDecoder().decode(
        Buffer.from(wire, 'base64'),
      );
      await sending(getSignatureFromTransaction(transaction));
      return signer.sendTransaction(wire, network);
    },
  };
}

function closingAs(
  signer: FacilitatorSvmSigner,
  patch: (data: Buffer) => unknown,
): FacilitatorSvmSigner {
  return {
    ...signer,
    async getAccountInfo(...args) {
      const found = (await signer.getAccountInfo?.(...args)) ?? null;
      if (!found || found.owner !== UPTO_PROGRAM.id) return found;
      const [encoded] = [found.data].flat();
      const data = Buffer.from(encoded ?? '', 'base64');
      if (data[CHANNEL_ACCOUNT.statusOffset] !== CLOSING) return found;
      patch(data);
      return { ...found, data: [data.toString('base64'), 'base64'] };
    },
  };
}

const sealingWithinGrace = (signer: FacilitatorSvmSigner) =>
  closingAs(signer, (data) => {
    data[CHANNEL_ACCOUNT.statusOffset] = OPEN;
  });

const graceJudgedOnChain = (signer: FacilitatorSvmSigner) =>
  closingAs(signer, (data) =>
    data.writeBigInt64LE(
      BigInt(
        Math.floor(Date.now() / BATCH_SESSION_DEFAULTS.millisecondsPerSecond),
      ),
      CHANNEL_ACCOUNT.closureStartedOffset,
    ),
  );

async function channelAt(
  signer: FacilitatorSvmSigner,
  channelId: string,
  terms: PaymentSessionTerms,
) {
  const found = await signer.getAccountInfo?.(channelId, terms.network);
  if (!found) return undefined;
  const [encoded] = [found.data].flat();
  return channelIn(
    { owner: found.owner, data: [encoded ?? '', 'base64'] },
    channelId,
    terms,
  );
}

async function closeAtSettled(
  manager: ReturnType<BatchSvmScheme['createRentCleanupManager']>,
  maxIdleSecs: number,
) {
  let closed: string | undefined;
  const failures: unknown[] = [];
  await manager.cleanup({
    maxIdleSecs,
    onClose: ({ transaction }) => {
      closed = transaction;
    },
    onError: (error) => failures.push(error),
  });
  if (closed === undefined && failures.length > 0) throw failures[0];
  return closed;
}

async function closableChannel(
  signer: FacilitatorSvmSigner,
  terms: PaymentSessionTerms,
  channelId: string,
  signedAtomic: string,
) {
  const found = await channelAt(signer, channelId, terms);
  if (!found) return undefined;
  const seen = found.settlement.settled;
  const ended = settledForGood(
    { status: found.status, graceEnds: graceEndsAt(found) },
    Date.now(),
  );
  if (!ended && seen < BigInt(signedAtomic)) return undefined;
  return ended || seen > 0n ? { ended, seen } : undefined;
}

async function channelStorageFor(
  terms: PaymentSessionTerms,
  { network }: Awaited<ReturnType<typeof requirementsFor>>,
  channelId?: string,
) {
  const storage = new InMemoryBatchChannelStorage();
  if (!channelId) return storage;
  await storage.recordOpen({
    network,
    channelId,
    payTo: terms.payTo,
    tokenProgram: UPTO_CHANNEL_SETTINGS.tokenProgram,
    expiresAt: 0,
    lastActivityAt: 0,
    receiverAuthorizer: terms.authorizer,
    callerIdentity: '',
    splits: paymentSplits(terms),
  });
  return storage;
}

export function batchFacilitatorFor(
  signer: FacilitatorSvmSigner,
  terms: PaymentSessionTerms,
  verifier = signer,
): BatchSellerOptions['facilitator'] {
  return async (pending, channel) => {
    const requirements = await requirementsFor(terms);
    const recorded = (channelId?: string) =>
      channelStorageFor(terms, requirements, channelId);
    const sessionStorage = await recorded(channel?.channelId);
    const scheme = (
      chain: FacilitatorSvmSigner,
      channelStorage = sessionStorage,
    ) =>
      new BatchSvmScheme(chain, {
        ...PAYMENT_TRANSACTION_LIMITS,
        pendingSettlementStore: pending,
        channelStorage,
        maxIdleSecs: 0,
        allowZeroChargeVoucher: true,
        computeUnitPriceMicroLamports:
          PAYMENT_TRANSACTION_PRICING.computeUnitPriceMicroLamports,
        facilitatorTransactionVersion:
          PAYMENT_TRANSACTION_PRICING.transactionVersion,
        transactionVersions: [PAYMENT_TRANSACTION_PRICING.transactionVersion],
      });
    const settling = scheme(signer);
    const verifying = verifier === signer ? settling : scheme(verifier);
    const settlerOf = (type: unknown) => {
      if (type === 'deposit') return verifying;
      return type === 'seal' ? scheme(graceJudgedOnChain(signer)) : settling;
    };
    return {
      topUp: (payload, own) => settling.settle(payload, own),
      async closeSettled(channelId, signedAtomic, { settled, sending }) {
        const found = await closableChannel(
          signer,
          terms,
          channelId,
          signedAtomic,
        );
        if (!found) return undefined;
        const { ended, seen } = found;
        await settled(seen);
        const chain = recordingSigner(signer, sending);
        const close = async (view: FacilitatorSvmSigner) =>
          closeAtSettled(
            scheme(view, await recorded(channelId)).createRentCleanupManager(
              requirements.network,
            ),
            ended ? 0 : 1,
          );
        const transaction = await close(chain);
        return {
          transaction:
            transaction ??
            (ended ? undefined : await close(sealingWithinGrace(chain))),
        };
      },
      verify: (payload, requirements) =>
        verifying.verify(payload, requirements),
      settle: (payload, requirements) =>
        settlerOf(payload.payload.type).settle(payload, requirements),
    };
  };
}
