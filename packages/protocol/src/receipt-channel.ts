// Parses receipt RPC metadata and bounded signed envelopes; signatures and storage are checked by callers.
import {
  CONTROL_LIMITS,
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_CODES,
  RECEIPT_CHANNEL_METHODS,
} from './constants';
import { encodeControlFrame } from './control-framing';
import { controlFail, controlHex, controlObject } from './control-validation';
import { confirmedReceipt, recordVersion } from './receipt';
import {
  receiptChannelBoundary,
  ReceiptChannelError,
} from './receipt-channel-errors';
import type {
  ReceiptChannelRequest,
  ReceiptChannelResponse,
  ReceiptEnvelope,
} from './receipt-channel-types';
import { parseBuyerReceipt, parseSellerReceipt } from './receipt-parser';
import type { ReceiptV1 } from './receipt-types';
import { parseBuyerReceiptV2, parseSellerReceiptV2 } from './receipt-v2-parser';
import type { ReceiptV2 } from './receipt-v2-types';
import { RECEIPT_V2 } from './receipt-v2/constants';
import {
  parseBuyerReceiptV3,
  parseSellerReceiptV3,
  RECEIPT_V3,
} from './receipt-v3';

export type * from './receipt-channel-types';
export {
  ReceiptChannelError,
  receiptChannelError,
} from './receipt-channel-errors';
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
function envelope(value: unknown): ReceiptEnvelope {
  const buyer =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'buyer');
  const input = controlObject(value, ['seller', ...(buyer ? ['buyer'] : [])]);
  const seller = controlObject(input.seller, ['record', 'signature']);
  const version = recordVersion(seller.record);
  if (version === RECEIPT_V3.version) {
    return {
      seller: signedPart(input.seller, parseSellerReceiptV3),
      ...(buyer && { buyer: signedPart(input.buyer, parseBuyerReceiptV3) }),
    };
  }
  return version === RECEIPT_V2.version
    ? envelopeV2(input, buyer)
    : envelopeV1(input, buyer);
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
      const split =
        !!input.params &&
        typeof input.params === 'object' &&
        Object.hasOwn(input.params, 'acceptVersion');
      const params = controlObject(input.params, [
        'executionRequestId',
        'requestDigest',
        ...(split ? ['acceptVersion'] : []),
      ]);
      if (split && params.acceptVersion !== RECEIPT_V3.version)
        throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.VERSION);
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
          ...(split && { acceptVersion: RECEIPT_V3.version }),
        },
      };
    }
    if (input.method !== RECEIPT_CHANNEL_METHODS.CONFIRM) return controlFail();
    const params = controlObject(input.params, ['receipt']);
    const receipt = confirmedReceipt(envelope(params.receipt));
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
        result: { receipt: envelope(result.receipt) },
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
