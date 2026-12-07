// Parses receipt RPC metadata and bounded signed envelopes; signatures and storage are checked by callers.
import {
  CONTROL_LIMITS,
  RECEIPT,
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_CODES,
  RECEIPT_CHANNEL_METHODS,
} from './constants';
import { encodeControlFrame } from './control-framing';
import { controlFail, controlHex, controlObject } from './control-validation';
import type { ConfirmedReceipt } from './receipt';
import {
  receiptChannelBoundary,
  ReceiptChannelError,
} from './receipt-channel-errors';
import type {
  ReceiptChannelRequest,
  ReceiptChannelResponse,
} from './receipt-channel-types';
import { parseBuyerReceipt, parseSellerReceipt } from './receipt-parser';
import type { ReceiptV1 } from './receipt-types';
import { parseBuyerReceiptV2, parseSellerReceiptV2 } from './receipt-v2-parser';
import type { ReceiptV2 } from './receipt-v2-types';
import { RECEIPT_V2 } from './receipt-v2/constants';

export type * from './receipt-channel-types';
export {
  ReceiptChannelError,
  receiptChannelError,
} from './receipt-channel-errors';
function recordVersion(value: unknown) {
  if (!value || typeof value !== 'object') return controlFail();
  return controlObject(value, Object.keys(value)).version;
}
function signedPart<T>(value: unknown, parse: (value: unknown) => T) {
  const signed = controlObject(value, ['record', 'signature']);
  return {
    record: parse(signed.record),
    signature: controlHex(signed.signature, CONTROL_LIMITS.signatureBytes),
  };
}
function envelopeV1(input: Record<string, unknown>, buyer: boolean): ReceiptV1 {
  const seller = signedPart(input.seller, parseSellerReceipt);
  if (!buyer) return { seller };
  return {
    seller,
    buyer: signedPart(input.buyer, parseBuyerReceipt),
  };
}
function envelopeV2(input: Record<string, unknown>, buyer: boolean): ReceiptV2 {
  const seller = signedPart(input.seller, parseSellerReceiptV2);
  if (!buyer) return { seller };
  return {
    seller,
    buyer: signedPart(input.buyer, parseBuyerReceiptV2),
  };
}
type ParsedEnvelope =
  | { version: typeof RECEIPT.version; receipt: ReceiptV1 }
  | { version: typeof RECEIPT_V2.version; receipt: ReceiptV2 };
function envelope(value: unknown): ParsedEnvelope {
  const buyer =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'buyer');
  const input = controlObject(value, ['seller', ...(buyer ? ['buyer'] : [])]);
  const seller = controlObject(input.seller, ['record', 'signature']);
  if (recordVersion(seller.record) === RECEIPT_V2.version)
    return { version: RECEIPT_V2.version, receipt: envelopeV2(input, buyer) };
  return { version: RECEIPT.version, receipt: envelopeV1(input, buyer) };
}
function confirmed(parsed: ParsedEnvelope): ConfirmedReceipt | undefined {
  if (parsed.version === RECEIPT_V2.version) {
    const { seller, buyer } = parsed.receipt;
    return buyer ? { seller, buyer } : undefined;
  }
  const { seller, buyer } = parsed.receipt;
  return buyer ? { seller, buyer } : undefined;
}
function header(value: unknown, keys: string[]) {
  const input = controlObject(value, keys);
  if (input.version !== RECEIPT_CHANNEL.version)
    throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.VERSION);
  return {
    input,
    requestId: controlHex(input.requestId, CONTROL_LIMITS.requestIdBytes),
  };
}
export function parseReceiptChannelRequest(
  value: unknown,
): ReceiptChannelRequest {
  return receiptChannelBoundary(() => {
    encodeControlFrame(value, RECEIPT_CHANNEL.frameBytes);
    const { input, requestId } = header(value, [
      'version',
      'requestId',
      'method',
      'params',
    ]);
    if (input.method === RECEIPT_CHANNEL_METHODS.GET) {
      const params = controlObject(input.params, [
        'executionRequestId',
        'requestDigest',
      ]);
      return {
        version: RECEIPT_CHANNEL.version,
        requestId,
        method: input.method,
        params: {
          executionRequestId: controlHex(
            params.executionRequestId,
            CONTROL_LIMITS.requestIdBytes,
          ),
          requestDigest: controlHex(params.requestDigest),
        },
      };
    }
    if (input.method !== RECEIPT_CHANNEL_METHODS.CONFIRM) return controlFail();
    const params = controlObject(input.params, ['receipt']);
    const receipt = confirmed(envelope(params.receipt));
    if (!receipt) return controlFail();
    return {
      version: RECEIPT_CHANNEL.version,
      requestId,
      method: input.method,
      params: { receipt },
    };
  });
}
export function parseReceiptChannelResponse(
  value: unknown,
): ReceiptChannelResponse {
  return receiptChannelBoundary(() => {
    encodeControlFrame(value, RECEIPT_CHANNEL.frameBytes);
    const success =
      !!value && typeof value === 'object' && Object.hasOwn(value, 'result');
    const { input, requestId } = header(value, [
      'version',
      'requestId',
      success ? 'result' : 'error',
    ]);
    if (success) {
      const result = controlObject(input.result, ['receipt']);
      return {
        version: RECEIPT_CHANNEL.version,
        requestId,
        result: { receipt: envelope(result.receipt).receipt },
      };
    }
    const error = controlObject(input.error, ['code']);
    const code = Object.values(RECEIPT_CHANNEL_CODES).find(
      (code) => code === error.code,
    );
    if (!code) return controlFail();
    return { version: RECEIPT_CHANNEL.version, requestId, error: { code } };
  });
}
