import { bytesHex, hexBytes } from '@gyblos/protocol/public-validation';
import type { Signer } from '@gyblos/protocol/signing';

import { AUTH_PHASE, AUTH_FLOW as FLOW } from './constants';
import { unavailable } from './http';

export function randomToken() {
  return bytesHex(crypto.getRandomValues(new Uint8Array(FLOW.tokenBytes)));
}
export async function digest(token: string) {
  return bytesHex(
    new Uint8Array(await crypto.subtle.digest('SHA-256', hexBytes(token))),
  );
}
async function deviceKey(token: string, usage: KeyUsage) {
  return crypto.subtle.importKey('raw', hexBytes(token), 'AES-GCM', false, [
    usage,
  ]);
}
export async function seal(token: string, code: string) {
  const iv = crypto.getRandomValues(new Uint8Array(FLOW.nonceBytes));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await deviceKey(token, 'encrypt'),
    new TextEncoder().encode(code),
  );
  return bytesHex(iv) + bytesHex(new Uint8Array(data));
}
export async function openCode(token: string, ciphertext: string) {
  const bytes = hexBytes(ciphertext);
  const iv = bytes.slice(0, FLOW.nonceBytes);
  const data = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    await deviceKey(token, 'decrypt'),
    bytes.slice(FLOW.nonceBytes),
  );
  return new TextDecoder('utf-8', { fatal: true }).decode(data);
}
export async function signingKey(secret: string): Promise<Signer> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey(
      'pkcs8',
      Uint8Array.from(atob(secret), (character) => character.charCodeAt(0)),
      { name: 'Ed25519' },
      false,
      ['sign'],
    );
  } catch {
    return unavailable(AUTH_PHASE.SIGNING);
  }
  return async (bytes) =>
    new Uint8Array(
      await crypto.subtle
        .sign('Ed25519', key, bytes)
        .catch(() => unavailable(AUTH_PHASE.SIGNING)),
    );
}
