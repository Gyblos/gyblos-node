import { createHmac, randomBytes } from 'node:crypto';

const SECRET_BYTES = 32;
const SECRET = randomBytes(SECRET_BYTES);

export const conversationCacheKey = (messages: readonly { role: string }[]) =>
  createHmac('sha256', SECRET)
    .update(JSON.stringify(messages.find(({ role }) => role === 'user') ?? ''))
    .digest('hex');
