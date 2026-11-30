import { createPrivateKey } from 'node:crypto';

import { WALLET } from './constants';
import { walletAddress } from './key';

export function walletKeyPair(secret: string) {
  const der = Buffer.from(secret, 'base64');
  try {
    const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const exported = key.export({ format: 'jwk' });
    if (key.asymmetricKeyType !== 'ed25519' || !exported.d || !exported.x)
      throw new Error('Invalid local wallet.');
    const seed = Buffer.from(exported.d, 'base64url');
    const publicKey = Buffer.from(exported.x, 'base64url');
    try {
      return Uint8Array.from([...seed, ...publicKey]);
    } finally {
      seed.fill(0);
    }
  } finally {
    der.fill(0);
  }
}

export function walletSecret(pair: Uint8Array, address: string) {
  if (pair.length !== WALLET.SEED_BYTES * 2)
    throw new Error('Invalid local wallet.');
  const key = createPrivateKey({
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      d: Buffer.from(pair.subarray(0, WALLET.SEED_BYTES)).toString('base64url'),
      x: Buffer.from(pair.subarray(WALLET.SEED_BYTES)).toString('base64url'),
    },
    format: 'jwk',
  });
  const der = key.export({ format: 'der', type: 'pkcs8' });
  try {
    const secret = der.toString('base64');
    if (walletAddress(secret) !== address)
      throw new Error('Invalid local wallet.');
    return secret;
  } finally {
    der.fill(0);
  }
}
