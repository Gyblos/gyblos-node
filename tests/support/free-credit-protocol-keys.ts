import assert from 'node:assert/strict';
import {
  createPrivateKey,
  createPublicKey,
  sign as opensslSign,
} from 'node:crypto';

import { FreeCreditError } from '@gyblos/protocol/free-credit';
import type { Signer } from '@gyblos/protocol/signing';

const SEED_HEX =
  '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60';
const OTHER_SEED_HEX =
  '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb';
const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function keyPair(seedHex: string) {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, Buffer.from(seedHex, 'hex')]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({
    format: 'der',
    type: 'spki',
  }) as Buffer;
  const raw = new Uint8Array(spki.subarray(-32));
  return { signer: signerFor(privateKey), address: base58Encode(raw) };
}

function signerFor(privateKey: ReturnType<typeof createPrivateKey>): Signer {
  return async (bytes) => new Uint8Array(opensslSign(null, bytes, privateKey));
}

function base58Encode(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let text = '';
  while (value > 0n) {
    text = BASE58[Number(value % 58n)]! + text;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    text = `1${text}`;
  }
  return text;
}

export const grantKey = keyPair(SEED_HEX);
export const buyer = keyPair(OTHER_SEED_HEX);
export const seller = keyPair(
  '1111111111111111111111111111111111111111111111111111111111111111',
);

export async function expectCode(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof FreeCreditError);
    assert.equal(error.code, code);
    return true;
  });
}
