import { createHmac, randomBytes } from 'node:crypto';

const SECRET = randomBytes(32);

export function conversationCacheKey(messages: readonly { role: string }[]) {
  const firstTurn = messages.findIndex(({ role }) => role === 'user') + 1;
  return createHmac('sha256', SECRET)
    .update(JSON.stringify(messages.slice(0, firstTurn || undefined)))
    .digest('hex');
}
