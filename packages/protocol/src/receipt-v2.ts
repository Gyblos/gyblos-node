// Paid receipt/v2 contract; signatures attest usage and channel claims, not chain settlement.
import { paidReceiptSignatures } from './paid-receipt-signatures';
import {
  parseBuyerReceiptV2,
  parseReceiptPaymentChannel,
  parseSellerReceiptV2,
} from './receipt-v2-parser';
import { RECEIPT_V2 } from './receipt-v2/constants';

export type * from './receipt-v2-types';
export { RECEIPT_V2 } from './receipt-v2/constants';
export {
  parseBuyerReceiptV2,
  parseReceiptPaymentChannel,
  parseSellerReceiptV2,
};

export const {
  digest: sellerReceiptDigestV2,
  signSeller: signSellerReceiptV2,
  signBuyer: signBuyerReceiptV2,
  verify: verifyReceiptV2,
} = paidReceiptSignatures(
  RECEIPT_V2,
  parseSellerReceiptV2,
  parseBuyerReceiptV2,
);
