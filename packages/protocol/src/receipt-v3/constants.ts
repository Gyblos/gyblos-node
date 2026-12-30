import { RECEIPT } from '../constants';

export const RECEIPT_V3 = {
  version: 3,
  sellerDomain: 'gyblos/receipt-seller/v3\n',
  buyerDomain: 'gyblos/receipt-buyer/v3\n',
  sellerRecordBytes: 6144,
  buyerRecordBytes: RECEIPT.buyerRecordBytes,
  maxGaps: 256,
  collectorHeader: 'Gyblos-Receipt-Version',
} as const;
