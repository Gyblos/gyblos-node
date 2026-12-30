// Defines content-free receipt evidence; callers own independent observations and node signers.
import type { OFFER_PRICING_KINDS } from '@gyblos/protocol/constants';
import type {
  BuyerReceiptV1,
  ReceiptV1,
  SellerReceiptV1,
} from '@gyblos/protocol/receipt';
import type {
  ReceiptPaymentChannel,
  ReceiptV2,
} from '@gyblos/protocol/receipt-v2';
import type {
  ReceiptV3,
  SplitReceiptChannel,
} from '@gyblos/protocol/receipt-v3';

export type FreeSellerReceiptInput = Omit<
  SellerReceiptV1,
  'version' | 'pricing' | 'amountAtomic' | 'feeAtomic'
>;
export type ReceiptExecutionContext = Pick<
  SellerReceiptV1,
  | 'requestId'
  | 'requestDigest'
  | 'sellerNodeId'
  | 'buyerNodeId'
  | 'owner'
  | 'selection'
  | 'reasoning'
  | 'streaming'
>;
export interface FreeBuyerReceiptInput {
  seller: ReceiptV1['seller'];
  cachedInputTokens?: number;
  context: ReceiptExecutionContext;
  observed: BuyerReceiptV1['observed'];
}

export interface PaidReceiptPayment {
  pricing: Extract<
    SellerReceiptV1['pricing'],
    { kind: typeof OFFER_PRICING_KINDS.PAID }
  >;
  amountAtomic: string;
  feeAtomic: string;
  channel: ReceiptPaymentChannel | SplitReceiptChannel;
}
export interface PaidSellerReceiptInput {
  record: FreeSellerReceiptInput;
  payment: PaidReceiptPayment;
}
export interface PaidBuyerReceiptInput extends Omit<
  FreeBuyerReceiptInput,
  'seller'
> {
  seller: ReceiptV2['seller'] | ReceiptV3['seller'];
  payment: PaidReceiptPayment;
}
