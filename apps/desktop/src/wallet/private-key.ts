import { getBase58Decoder, getBase58Encoder } from '@solana/kit';

import { KEY_LIMITS } from '@gyblos/config';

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
