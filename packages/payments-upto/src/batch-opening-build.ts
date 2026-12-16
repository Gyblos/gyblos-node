// One canonical SDK deposit builder, shared by signing and offline recovery message reconstruction.
import { blockhash, getCompiledTransactionMessageDecoder } from '@solana/kit';
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from '@x402/svm';
import { buildDepositPayload } from '@x402/svm/batch-settlement/client';

import { PAYMENT_TRANSACTION_PRICING } from '@gyblos/config/payment-fees';
import { paymentSplits } from '@gyblos/protocol/payment-binding';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { openingMessage } from './batch-opening-proof';
import { requirementsFor } from './batch-session-checks';
import type { BatchBuyerOptions, BatchRecord } from './batch-session-types';
import {
  BATCH_BUYER_CHECKPOINTS,
  COMPUTE_BUDGET_INSTRUCTIONS as BUDGET,
} from './constants';

const PRICING = PAYMENT_TRANSACTION_PRICING;
function openingPrice(record: BatchRecord): number {
  if (
    !record.opening &&
    !record.pending[BATCH_BUYER_CHECKPOINTS.OPENING_TRANSACTION]
  )
    return PRICING.computeUnitPriceMicroLamports;
  try {
    const message = getCompiledTransactionMessageDecoder().decode(
      openingMessage(record),
    );
    if (message.version === 1) return PRICING.computeUnitPriceMicroLamports;
    for (const instruction of message.instructions) {
      const data = instruction.data;
      if (
        message.staticAccounts[instruction.programAddressIndex] !==
          COMPUTE_BUDGET_PROGRAM_ADDRESS ||
        data?.[0] !== BUDGET.setComputeUnitPrice ||
        data.length !== BUDGET.priceBytes
      )
        continue;
      const saved = Number(Buffer.from(data).readBigUInt64LE(1));
      return (
        PRICING.earlierComputeUnitPricesMicroLamports.find(
          (price) => price === saved,
        ) ?? PRICING.computeUnitPriceMicroLamports
      );
    }
  } catch {
    return PRICING.computeUnitPriceMicroLamports;
  }
  return PRICING.computeUnitPriceMicroLamports;
}

export async function buildBuyerOpening(
  record: BatchRecord,
  payer: BatchBuyerOptions['payer'],
) {
  const hints = record.hints;
  if (!hints) return sessionFail(SESSION_CODES.UNVERIFIED);
  const terms = record.terms;
  const requirements = await requirementsFor(terms);
  return buildDepositPayload({
    payer,
    receiver: terms.payTo,
    receiverAuthorizer: terms.authorizer,
    mint: terms.mint,
    feePayer: terms.feePayer,
    tokenProgram: TOKEN_PROGRAM_ADDRESS,
    blockhash: {
      blockhash: blockhash(hints.blockhash),
      lastValidBlockHeight: BigInt(hints.lastValidBlockHeight),
    },
    openSlot: BigInt(hints.slot),
    salt: BigInt(record.salt),
    depositAmount: BigInt(terms.depositAtomic),
    firstCharge: 0n,
    allowZeroFirstCharge: true,
    withdrawDelay: terms.withdrawDelaySeconds,
    memo: String(requirements.extra?.memo),
    splits: paymentSplits(terms),
    transactionVersion: PRICING.transactionVersion,
    computeUnitPriceMicroLamports: openingPrice(record),
  });
}
