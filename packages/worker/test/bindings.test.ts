import assert from 'node:assert/strict';
import test from 'node:test';

import { binding, isDatabase, isLimiter } from '@gyblos/worker/bindings';

void test('bindings are read only from objects, and guards require the methods they use', () => {
  assert.equal(binding(undefined, 'DB'), undefined);
  assert.equal(binding({ DB: 'value' }, 'DB'), 'value');
  assert.equal(isDatabase({ prepare: () => undefined }), false);
  assert.equal(
    isDatabase({ prepare: () => undefined, batch: () => undefined }),
    true,
  );
  assert.equal(isLimiter({ limit: () => undefined }), true);
  assert.equal(isLimiter({}), false);
});
