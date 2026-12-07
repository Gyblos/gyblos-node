// Bounded receipt RPC shapes; no inference input or storage policy belongs on this channel.
import type {
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_METHODS,
  ReceiptChannelCode,
} from './constants';
import type { ConfirmedReceipt } from './receipt';
import type { ReceiptV1 } from './receipt-types';
import type { ReceiptV2 } from './receipt-v2-types';

export type { ConfirmedReceipt } from './receipt';
export type ReceiptEnvelope = ReceiptV1 | ReceiptV2;
export interface ReceiptLookup {
  executionRequestId: string;
  requestDigest: string;
}
export type ReceiptChannelRequest = {
  version: typeof RECEIPT_CHANNEL.version;
  requestId: string;
} & (
  | { method: typeof RECEIPT_CHANNEL_METHODS.GET; params: ReceiptLookup }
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
