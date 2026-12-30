import {
  address,
  getBase58Encoder,
  getPublicKeyFromAddress,
  signatureBytes,
  verifySignature,
} from '@solana/kit';
import { encodeVoucherMessageBytes } from '@x402/svm';

import { canonicalJson } from '@gyblos/protocol';
import type {
  SessionBill,
  SessionVoucher,
} from '@gyblos/protocol/payment-session';
import type { SessionApproval } from '@gyblos/protocol/session-blocks';

import { voucherFor } from './batch-session-checks';
import { active } from './batch-session-common';
import type { BatchRecord, BatchSellerContext } from './batch-session-types';

function unsignedBill(
  state: BatchRecord,
  approval: SessionApproval,
): SessionBill | undefined {
  if ('bill' in approval) {
    const { bill } = approval;
    const request = state.requests[bill.requestId];
    return request?.bill &&
      !request.accepted &&
      !state.blocks?.[bill.requestId] &&
      canonicalJson(request.bill) === canonicalJson(bill)
      ? request.bill
      : undefined;
  }
  const intent = state.blocks?.[approval.requestId]?.pending?.intent;
  return intent?.index === approval.index &&
    intent.digest === approval.blockDigest &&
    intent.bill.requestDigest === approval.requestDigest
    ? intent.bill
    : undefined;
}

async function signedBy(signer: string, voucher: SessionVoucher) {
  return verifySignature(
    await getPublicKeyFromAddress(address(signer)),
    signatureBytes(getBase58Encoder().encode(voucher.signature)),
    encodeVoucherMessageBytes({
      channelId: voucher.channelId,
      cumulativeAmount: BigInt(voucher.maxClaimableAmount),
      expiresAt: BigInt(voucher.expiresAt),
    }),
  );
}

export async function awaitsApproval(
  { options, store }: Pick<BatchSellerContext, 'options' | 'store'>,
  approval: SessionApproval,
  peer: string,
): Promise<boolean> {
  if (peer !== options.terms.buyerNodeId) return false;
  try {
    const state = store.read();
    active(state, options.now());
    const bill = unsignedBill(state, approval);
    const voucher = voucherFor(approval.voucher);
    return (
      bill !== undefined &&
      state.opening !== null &&
      voucher.channelId === state.channelId &&
      voucher.maxClaimableAmount === bill.cumulativeAtomic &&
      (await signedBy(state.opening.channelConfig.payerAuthorizer, voucher))
    );
  } catch {
    return false;
  }
}
