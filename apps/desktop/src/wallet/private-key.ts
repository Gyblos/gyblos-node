import { getBase58Decoder, getBase58Encoder } from '@solana/kit';

import { KEY_LIMITS } from '@gyblos/config';

import { WALLET_PRIVATE_KEY } from './constants';

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]+$/;

export function exportWalletPrivateKey(pair: Uint8Array, address: string) {
  if (
    pair.length !== KEY_LIMITS.keyPairBytes ||
    getBase58Decoder().decode(pair.subarray(KEY_LIMITS.keyPairBytes / 2)) !==
      address
  )
    return null;
  return getBase58Decoder().decode(pair);
}

export function parseWalletPrivateKey(value: unknown) {
  if (typeof value !== 'string' || !BASE58.test(value)) return null;
  const bytes = getBase58Encoder().encode(value);
  try {
    return bytes.length === KEY_LIMITS.keyPairBytes ? value : null;
  } finally {
    new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length).fill(0);
  }
}

export type WalletPrivateKeyReply =
  | {
      status: typeof WALLET_PRIVATE_KEY.STATUS.SHOWN;
      key: string;
    }
  | {
      status:
        | typeof WALLET_PRIVATE_KEY.STATUS.CANCELLED
        | typeof WALLET_PRIVATE_KEY.STATUS.FAILED;
    };

export function parseWalletPrivateKeyReply(
  value: unknown,
): WalletPrivateKeyReply {
  const { STATUS } = WALLET_PRIVATE_KEY;
  if (!value || typeof value !== 'object' || !('status' in value))
    return { status: STATUS.FAILED };
  const keys = Object.keys(value).sort().join(',');
  if (value.status === STATUS.CANCELLED && keys === 'status')
    return { status: STATUS.CANCELLED };
  if (
    value.status !== STATUS.SHOWN ||
    keys !== 'key,status' ||
    !('key' in value)
  )
    return { status: STATUS.FAILED };
  const key = parseWalletPrivateKey(value.key);
  return key ? { status: STATUS.SHOWN, key } : { status: STATUS.FAILED };
}
