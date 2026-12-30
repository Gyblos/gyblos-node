import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';

import type { PersonalMask } from '@gyblos/buyer/personal-data';
import { secretMasks } from '@gyblos/buyer/secret-mask';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { ToolChatMessage } from '@gyblos/protocol/tools';

export const PLACEHOLDER = /GYBLOS_SECRET_[0-9a-f]{12}/u;
export const body = (length: number) =>
  'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8s9T0'.repeat(4).slice(0, length);
export const GITHUB = `ghp_${body(36)}`;
export const PEM = [
  `-----BEGIN ${'PRIVATE'} KEY-----`,
  body(64),
  body(48),
  `-----END ${'PRIVATE'} KEY-----`,
].join('\n');
export const user = (content: string) => ({
  role: FREE_CHAT_ROLES.USER,
  content,
});
export const only = (sent: string) => {
  const [placeholder] = sent.match(PLACEHOLDER) ?? [];
  assert.ok(placeholder, `no placeholder in ${sent}`);
  return placeholder;
};
export const written = (mask: PersonalMask, content: string): unknown =>
  JSON.parse(
    mask.shownCalls([
      { id: 'call_1', name: 'Write', arguments: JSON.stringify({ content }) },
    ])[0]?.arguments ?? '',
  ).content;

export function solanaKeypair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return Buffer.concat([
    privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32),
    publicKey.export({ format: 'der', type: 'spki' }).subarray(-32),
  ]);
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function base58(bytes: Uint8Array) {
  let value = BigInt(`0x${Buffer.from(bytes).toString('hex')}`);
  let text = '';
  while (value > 0n) {
    text = `${ALPHABET[Number(value % 58n)]}${text}`;
    value /= 58n;
  }
  return text;
}

export const sentBy = (
  mask: PersonalMask,
  messages: readonly ToolChatMessage[],
) => JSON.stringify(mask.sent({ maxTokens: 10, messages: [...messages] }));

export function begunTurn(question: string) {
  const masks = secretMasks(undefined);
  const mask = masks();
  const name = only(sentBy(mask, [user(question)]));
  const call = (tool: string, input: Record<string, unknown>) =>
    JSON.parse(
      mask.shownCalls([
        { id: 'call_1', name: tool, arguments: JSON.stringify(input) },
      ])[0]?.arguments ?? '',
    );
  return { masks, mask, name, call };
}
