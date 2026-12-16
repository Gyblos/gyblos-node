import { createPrivateKey } from 'node:crypto';

import { KEY_LIMITS } from '@gyblos/config';

import { WALLET_STORE_ERROR } from './constants';
import { walletAddress } from './key';
import { WalletStoreError } from './store-error';

function invalid() {
  return new WalletStoreError(WALLET_STORE_ERROR.SECRET_INVALID);
}

export function walletKeyPair(secret: string) {
  const der = Buffer.from(secret, 'base64');
  try {
    const key = createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const exported = key.export({ format: 'jwk' });
    if (key.asymmetricKeyType !== 'ed25519' || !exported.d || !exported.x)
      throw invalid();
    const seed = Buffer.from(exported.d, 'base64url');
    const publicKey = Buffer.from(exported.x, 'base64url');
    try {
      if (seed.length + publicKey.length !== KEY_LIMITS.keyPairBytes)
        throw invalid();
      const pair = new Uint8Array(KEY_LIMITS.keyPairBytes);
      pair.set(seed);
      pair.set(publicKey, seed.length);
      return pair;
    } finally {
      seed.fill(0);
    }
  } finally {
    der.fill(0);
  }
}

export function walletSecret(pair: Uint8Array, address: string) {
  if (pair.length !== KEY_LIMITS.keyPairBytes) throw invalid();
  const half = pair.length / 2;
  const seed = Buffer.from(pair.subarray(0, half));
  try {
    const key = createPrivateKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        d: seed.toString('base64url'),
        x: Buffer.from(pair.subarray(half)).toString('base64url'),
      },
      format: 'jwk',
    });
    const der = key.export({ format: 'der', type: 'pkcs8' });
    try {
      const secret = der.toString('base64');
      if (walletAddress(secret) !== address) throw invalid();
      return secret;
    } finally {
      der.fill(0);
    }
  } finally {
    seed.fill(0);
  }
}
