// Bounded receipt RPC shapes; no inference input or storage policy belongs on this channel.
import type {
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_METHODS,
  ReceiptChannelCode,
} from './constants';
import type { AnyReceipt, ConfirmedReceipt } from './receipt';
import type { RECEIPT_V3 } from './receipt-v3/constants';

export type { ConfirmedReceipt } from './receipt';
export type ReceiptEnvelope = AnyReceipt;
export interface ReceiptLookup {
  executionRequestId: string;
  requestDigest: string;
}
export type ReceiptChannelRequest = {
  version: typeof RECEIPT_CHANNEL.version;
  requestId: string;
} & (
  | {
      method: typeof RECEIPT_CHANNEL_METHODS.GET;
      params: ReceiptLookup & { acceptVersion?: typeof RECEIPT_V3.version };
    }
  | {
      method: typeof RECEIPT_CHANNEL_METHODS.CONFIRM;
      params: { receipt: ConfirmedReceipt };
    }
);
export type ReceiptChannelResponse = {
  version: typeof RECEIPT_CHANNEL.version;
  requestId: string;
} & (
  | { result: { receipt: ReceiptEnvelope }; error?: never }
  | { error: { code: ReceiptChannelCode }; result?: never }
);
