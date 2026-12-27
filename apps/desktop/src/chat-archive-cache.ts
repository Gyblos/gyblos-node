import type {
  CanonicalConversationData,
  CanonicalMessage,
  CanonicalMessageData,
} from './chat-archive-canonical';
import { CHAT_STORAGE } from './constants';

export type CacheEntry =
  { key: string; full: false } | { key: string; full: true; value: unknown };
export type KeyedConversation<
  Message extends CanonicalMessageData = CanonicalMessage,
> = {
  key: string;
  canonical: CanonicalConversationData<Message>;
  messageKeys: string[];
};

export function exactObject(value: unknown, keys: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = Object.fromEntries(Object.entries(value));
  return Object.keys(item).sort().join(',') === keys ? item : null;
}
export function validCacheKey(value: unknown): value is string {
  return typeof value === 'string' && CHAT_STORAGE.ID_PATTERN.test(value);
}
export function parseCacheEntry(value: unknown): CacheEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (
    !('cacheKey' in value) ||
    !Object.prototype.hasOwnProperty.call(value, 'cacheKey') ||
    !validCacheKey(value.cacheKey)
  )
    return null;
  const keys = Object.keys(value).length;
  if (keys === 1) return { key: value.cacheKey, full: false };
  if (
    keys === 2 &&
    'value' in value &&
    Object.prototype.hasOwnProperty.call(value, 'value')
  )
    return { key: value.cacheKey, full: true, value: value.value };
  return null;
}
