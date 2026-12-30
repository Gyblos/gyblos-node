// Authenticates historical receipts against an injected atomic store; never executes inference or payments.
import { canonicalJson } from '@gyblos/protocol';
import {
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_CODES,
  RECEIPT_CHANNEL_METHODS,
} from '@gyblos/protocol/constants';
import { controlHex } from '@gyblos/protocol/control-validation';
import {
  confirmedReceipt,
  sellerReceiptDigestByVersion,
  verifyReceiptByVersion,
  type AnyReceipt,
} from '@gyblos/protocol/receipt';
import {
  parseReceiptChannelRequest,
  ReceiptChannelError,
  receiptChannelError,
  type ConfirmedReceipt,
  type ReceiptChannelRequest,
  type ReceiptChannelResponse,
  type ReceiptLookup,
} from '@gyblos/protocol/receipt-channel';
import { RECEIPT_V3 } from '@gyblos/protocol/receipt-v3';

export interface ReceiptStoreKey extends ReceiptLookup {
  buyerNodeId: string;
  sellerNodeId: string;
}
export interface ReceiptStore {
  load(
    key: ReceiptStoreKey,
    signal: AbortSignal,
  ): Promise<AnyReceipt | undefined>;
  // Atomic compare-and-set: true only for this exact pair (including idempotent repeats), false for conflicts.
  confirm(receipt: ConfirmedReceipt, signal: AbortSignal): Promise<boolean>;
}
export interface ReceiptService {
  respond(
    value: unknown,
    peer: string,
    signal: AbortSignal,
  ): Promise<ReceiptChannelResponse>;
}
function check(signal: AbortSignal) {
  if (signal.aborted)
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.CANCELLED);
}
async function receiptExchange(
  options: { store: ReceiptStore },
  local: string,
  request: ReceiptChannelRequest,
  peer: string,
  signal: AbortSignal,
): Promise<AnyReceipt> {
  const confirming = request.method === RECEIPT_CHANNEL_METHODS.CONFIRM;
  const incoming = confirming ? request.params.receipt : undefined;
  if (
    incoming &&
    (incoming.seller.record.buyerNodeId !== peer ||
      incoming.seller.record.sellerNodeId !== local)
  )
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.BINDING);
  const key = {
    sellerNodeId: local,
    buyerNodeId: peer,
    ...(request.method === RECEIPT_CHANNEL_METHODS.GET
      ? {
          executionRequestId: request.params.executionRequestId,
          requestDigest: request.params.requestDigest,
        }
      : {
          executionRequestId: request.params.receipt.seller.record.requestId,
          requestDigest: request.params.receipt.seller.record.requestDigest,
        }),
  };
  const loaded = await options.store.load(key, signal);
  check(signal);
  if (!loaded) throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.NOT_FOUND);
  const stored = await verifyReceiptByVersion(loaded);
  check(signal);
  const record = stored.seller.record;
  if (
    record.sellerNodeId !== local ||
    record.buyerNodeId !== peer ||
    record.requestId !== key.executionRequestId ||
    record.requestDigest !== key.requestDigest
  )
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.NOT_FOUND);
  if (
    request.method === RECEIPT_CHANNEL_METHODS.GET &&
    (record.version === RECEIPT_V3.version) !==
      (request.params.acceptVersion === RECEIPT_V3.version)
  )
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.VERSION);
  if (!incoming) return stored;
  const verified = await verifyReceiptByVersion(incoming);
  check(signal);
  if (
    !verified.buyer ||
    (await sellerReceiptDigestByVersion(verified.seller.record)) !==
      (await sellerReceiptDigestByVersion(record))
  )
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.BINDING);
  check(signal);
  const result = confirmedReceipt(verified);
  if (!result) throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.BINDING);
  if (stored.buyer) {
    if (canonicalJson(stored.buyer) !== canonicalJson(result.buyer))
      throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.CONFLICT);
    return stored;
  }
  if (!(await options.store.confirm(result, signal)))
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.CONFLICT);
  check(signal);
  return result;
}
export function createReceiptService(options: {
  nodeId: string;
  store: ReceiptStore;
}): ReceiptService {
  const local = controlHex(options.nodeId);

  return {
    async respond(value, peer, signal) {
      check(signal);
      const request = parseReceiptChannelRequest(value);
      try {
        const receipt = await receiptExchange(
          options,
          local,
          request,
          controlHex(peer),
          signal,
        );
        check(signal);
        return {
          version: RECEIPT_CHANNEL.version,
          requestId: request.requestId,
          result: { receipt },
        };
      } catch (error) {
        check(signal);
        return {
          version: RECEIPT_CHANNEL.version,
          requestId: request.requestId,
          error: { code: receiptChannelError(error).code },
        };
      }
    },
  };
}
