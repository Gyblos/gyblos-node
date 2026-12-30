import {
  JSON_TYPE,
  LIMITS,
  PROVIDER_URLS,
  PROVIDERS,
  TOKEN_PREFIX,
  type External,
} from '../constants';
import { invalid, type Chat } from '../contract';

function fromBase64(value: string) {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}
function bytesText(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}
async function wrappingKey(master: string) {
  const raw = fromBase64(master);
  if (raw.length !== LIMITS.secret) return invalid();
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
}
function params(
  owner: string,
  provider: External,
  iv: Uint8Array<ArrayBuffer>,
) {
  return {
    name: 'AES-GCM',
    iv,
    additionalData: new TextEncoder().encode(JSON.stringify([owner, provider])),
  };
}
export async function sealSecret(
  master: string,
  owner: string,
  provider: External,
  secret: string,
) {
  const key = await wrappingKey(master);
  const iv = crypto.getRandomValues(new Uint8Array(LIMITS.iv));
  const encrypted = await crypto.subtle.encrypt(
    params(owner, provider, iv),
    key,
    new TextEncoder().encode(secret),
  );
  return bytesText(iv) + '.' + bytesText(new Uint8Array(encrypted));
}
export async function openSecret(
  master: string,
  owner: string,
  provider: External,
  stored: string,
) {
  const [iv, data] = stored.split('.');
  if (!iv || !data) return invalid();
  const raw = await crypto.subtle.decrypt(
    params(owner, provider, fromBase64(iv)),
    await wrappingKey(master),
    fromBase64(data),
  );
  return new TextDecoder().decode(raw);
}
export function providerRequest(
  provider: External,
  secret: string,
  body: Chat,
  signal: AbortSignal,
) {
  const payload =
    body.stream && provider !== PROVIDERS.ANTHROPIC
      ? { ...body, stream_options: { include_usage: true } }
      : body;
  return new Request(PROVIDER_URLS[provider], {
    method: 'POST',
    headers: {
      'content-type': JSON_TYPE,
      authorization: TOKEN_PREFIX + secret,
    },
    body: JSON.stringify(payload),
    redirect: 'manual',
    signal,
  });
}
