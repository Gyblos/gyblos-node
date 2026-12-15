// Creates and validates local Ed25519 material; exports no signing or payment API.
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
} from 'node:crypto';

import { getBase58Decoder } from '@solana/kit';

import { WALLET, WALLET_STORE_ERROR } from './constants';
import { WalletStoreError } from './store-error';

export function createWalletSecret() {
  const pair = generateKeyPairSync('ed25519');
  const bytes = pair.privateKey.export({ format: 'der', type: 'pkcs8' });
  try {
    return bytes.toString('base64');
  } finally {
    bytes.fill(0);
  }
}

export function walletAddress(secret: string) {
  if (
    !/^[A-Za-z0-9+/]+={0,2}$/.test(secret) ||
    secret.length > WALLET.MAX_SECRET_BYTES
  )
    throw new WalletStoreError(WALLET_STORE_ERROR.SECRET_INVALID);
  const bytes = Buffer.from(secret, 'base64');
  try {
    if (bytes.toString('base64') !== secret)
      throw new WalletStoreError(WALLET_STORE_ERROR.SECRET_INVALID);
    const key = createPrivateKey({ key: bytes, format: 'der', type: 'pkcs8' });
    if (key.asymmetricKeyType !== 'ed25519')
      throw new WalletStoreError(WALLET_STORE_ERROR.SECRET_INVALID);
    const publicKey = createPublicKey(key).export({ format: 'jwk' });
    if (!publicKey.x)
      throw new WalletStoreError(WALLET_STORE_ERROR.SECRET_INVALID);
    return getBase58Decoder().decode(Buffer.from(publicKey.x, 'base64url'));
  } finally {
    bytes.fill(0);
  }
}
