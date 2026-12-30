import assert from 'node:assert/strict';

import type { PersonalMask } from '@gyblos/buyer/personal-data';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';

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
