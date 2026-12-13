import assert from 'node:assert/strict';
import test from 'node:test';

import { allowed, type RateLimiter } from '@gyblos/worker/rate-limit';

function limiter(
  limit: (options: { key: string }) => Promise<{ success: boolean }>,
): RateLimiter {
  return { limit };
}

void test('only an explicit success admits; a refusal, a throw or a rejection denies', async () => {
  assert.equal(
    await allowed(
      limiter(() => Promise.resolve({ success: true })),
      'key',
    ),
    true,
  );
  assert.equal(
    await allowed(
      limiter(() => Promise.resolve({ success: false })),
      'key',
    ),
    false,
  );
  assert.equal(
    await allowed(
      limiter(() => {
        throw new Error('binding failed');
      }),
      'key',
    ),
    false,
  );
  assert.equal(
    await allowed(
      limiter(() => Promise.reject(new Error('binding failed'))),
      'key',
    ),
    false,
  );
});
