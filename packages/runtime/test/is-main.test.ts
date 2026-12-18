import assert from 'node:assert/strict';
import test from 'node:test';

import { isMain } from '../src/process';

const MODULE_URL = 'file:///tmp/gyblos-entry.ts';

void test('a missing entry path is never the main module', () => {
  assert.equal(isMain(MODULE_URL, undefined), false);
  assert.equal(isMain(MODULE_URL, ''), false);
});

void test('only the module the entry path points at is the main module', () => {
  assert.equal(isMain(MODULE_URL, '/tmp/gyblos-entry.ts'), true);
  assert.equal(isMain(MODULE_URL, '/tmp/other.ts'), false);
});
