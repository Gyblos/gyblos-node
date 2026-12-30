import { createPrivateKey, createPublicKey } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const PKCS8_SEED = Buffer.from('302e020100300506032b657004220420', 'hex');
const ALPHABET_SIZE = BigInt(ALPHABET.length);
const HEX_RADIX = 16;
const BYTE_MAX = 255;
const SEED_BYTES = 32;
const KEYPAIR_BYTES = 64;

function base58Bytes(text: string): Buffer | undefined {
  let value = 0n;
  for (const character of text)
    value = value * ALPHABET_SIZE + BigInt(ALPHABET.indexOf(character));
  const hex = value.toString(HEX_RADIX);
  if (hex.length > KEYPAIR_BYTES * 2) return undefined;
  return Buffer.from(hex.padStart(KEYPAIR_BYTES * 2, '0'), 'hex');
}

function listedBytes(text: string): Buffer | undefined {
  const values = text.slice(1, -1).split(',').map(Number);
  return values.every((value) => value <= BYTE_MAX)
    ? Buffer.from(values)
    : undefined;
}

export function isSolanaKeypair(text: string): boolean {
  const pair = text.startsWith('[') ? listedBytes(text) : base58Bytes(text);
  if (!pair) return false;
  const derived = createPublicKey(
    createPrivateKey({
      key: Buffer.concat([PKCS8_SEED, pair.subarray(0, SEED_BYTES)]),
      format: 'der',
      type: 'pkcs8',
    }),
  ).export({ format: 'der', type: 'spki' });
  return derived.subarray(-SEED_BYTES).equals(pair.subarray(SEED_BYTES));
}
