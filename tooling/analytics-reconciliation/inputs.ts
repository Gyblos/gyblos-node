import {
  address,
  getBase58Encoder,
  getPublicKeyFromAddress,
  signatureBytes,
  verifySignature,
} from '@solana/kit';
import { encodeVoucherMessageBytes } from '@x402/svm';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { MAINNET_GYBLOS_TREASURY } from '@gyblos/config/network';
import { ANALYSIS, LIMITS } from '@gyblos/gateway/reconciliation';
import {
  controlAddress,
  controlArray,
  controlAtomic,
  controlFail,
  controlHex,
  controlInteger,
  controlObject,
  controlText,
} from '@gyblos/protocol/control-validation';
import { PAYMENT_SESSION } from '@gyblos/protocol/payment-session';
import { parseTokenPricesV2 } from '@gyblos/protocol/pricing-v2';

import { BOUNDS, PATH } from './constants';

function pins(value: unknown) {
  const data = controlObject(value, [
    'channel',
    'payer',
    'payTo',
    'feePayer',
    'authorizer',
    'owner',
    'buyer',
    'seller',
    'model',
    'prices',
  ]);
  const payer = controlAddress(data.payer);
  const payTo = controlAddress(data.payTo);
  const feePayer = controlAddress(data.feePayer);
  const seller = controlHex(data.seller);
  const buyer = controlHex(data.buyer);
  if (
    new Set([payer, payTo, feePayer, MAINNET_GYBLOS_TREASURY]).size !==
      BOUNDS.parties ||
    seller === buyer
  )
    controlFail();
  return {
    channel: controlAddress(data.channel),
    payer,
    payTo,
    feePayer,
    authorizer: controlAddress(data.authorizer),
    owner: controlAddress(data.owner),
    seller,
    buyer,
    model: controlText(data.model, LIMITS.modelLen),
    prices: parseTokenPricesV2(data.prices),
  };
}
export type Pin = ReturnType<typeof pins>;

function parseChannel(value: unknown) {
  const limited =
    !!value && typeof value === 'object' && Object.hasOwn(value, 'maxInFlight');
  const data = controlObject(value, [
    'source',
    'pin',
    'voucher',
    'expected',
    'items',
    ...(limited ? ['maxInFlight'] : []),
  ]);
  const { source, voucher } = data;
  if (
    source !== PATH.DIRECT &&
    source !== PATH.GATEWAY &&
    source !== PATH.NATIVE
  )
    return controlFail();
  if (limited && source === PATH.GATEWAY) return controlFail();
  return {
    source,
    maxInFlight: limited
      ? controlInteger(
          data.maxInFlight,
          1,
          BATCH_SESSION_DEFAULTS.maxActiveRequests,
        )
      : 1,
    pin: pins(data.pin),
    voucher,
    expected: controlInteger(data.expected, 1, ANALYSIS.maxAuditRows),
    items: controlArray(data.items, ANALYSIS.maxAuditRows),
  } as const;
}
export function auditInput(input: unknown, now: number) {
  const data = controlObject(input, ['through', 'channels']);
  const through = controlInteger(data.through, LIMITS.day, now);
  const channels = controlArray(data.channels, BOUNDS.channels).map(
    parseChannel,
  );
  const total = channels.reduce((count, row) => count + row.expected, 0);
  if (
    through !== now - (now % LIMITS.day) ||
    !channels.length ||
    total > ANALYSIS.maxAuditRows ||
    new Set(channels.map((row) => row.pin.channel)).size !== channels.length ||
    (channels.length > 1 && channels.some((row) => row.source === PATH.DIRECT))
  )
    controlFail();
  return { through, channels };
}
export type Channel = ReturnType<typeof parseChannel>;
export async function verifyVoucher({ pin, voucher }: Channel, amount: bigint) {
  const row = controlObject(voucher, [
    'channelId',
    'maxClaimableAmount',
    'expiresAt',
    'signature',
  ]);
  const expiresAt = PAYMENT_SESSION.voucherExpiry;
  if (
    row.channelId !== pin.channel ||
    row.expiresAt !== expiresAt ||
    amount <= 0n ||
    BigInt(controlAtomic(row.maxClaimableAmount)) !== amount
  )
    controlFail();
  const signer = await getPublicKeyFromAddress(address(pin.authorizer));
  const signature = signatureBytes(
    getBase58Encoder().encode(controlText(row.signature, BOUNDS.signature)),
  );
  const message = encodeVoucherMessageBytes({
    channelId: pin.channel,
    cumulativeAmount: amount,
    expiresAt: BigInt(expiresAt),
  });
  if (!(await verifySignature(signer, signature, message))) controlFail();
}
