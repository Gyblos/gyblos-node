import type { D1Database } from './d1';
import type { RateLimiter } from './rate-limit';

export function binding(bindings: unknown, name: string): unknown {
  return bindings && typeof bindings === 'object'
    ? Reflect.get(bindings, name)
    : undefined;
}

export function hasMethod(value: unknown, method: string) {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof Reflect.get(value, method) === 'function'
  );
}

export function isDatabase(value: unknown): value is D1Database {
  return hasMethod(value, 'prepare') && hasMethod(value, 'batch');
}

export function isLimiter(value: unknown): value is RateLimiter {
  return hasMethod(value, 'limit');
}
