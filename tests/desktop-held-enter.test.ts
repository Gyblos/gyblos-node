import assert from 'node:assert/strict';
import test from 'node:test';

import { ignoreHeldEnter } from '@gyblos/desktop/held-enter';

type Key = { key: string; repeat?: boolean; shiftKey?: boolean };

function press({ key, repeat = false, shiftKey = false }: Key, tagName = '') {
  const stopped = { action: false, handlers: false };
  ignoreHeldEnter({
    key,
    repeat,
    shiftKey,
    target: { tagName },
    preventDefault: () => {
      stopped.action = true;
    },
    stopPropagation: () => {
      stopped.handlers = true;
    },
  });
  return stopped;
}
const STOPPED = { action: true, handlers: true };
const PASSED = { action: false, handlers: false };

void test('a held Enter does nothing in the chat box, a button or a menu search', () => {
  for (const tagName of ['TEXTAREA', 'BUTTON', 'INPUT'])
    assert.deepEqual(press({ key: 'Enter', repeat: true }, tagName), STOPPED);
  assert.deepEqual(
    press({ key: 'Enter', repeat: true, shiftKey: true }, 'BUTTON'),
    STOPPED,
  );
});

void test('one press of Enter, held arrows and held new lines still work', () => {
  assert.deepEqual(press({ key: 'Enter' }, 'TEXTAREA'), PASSED);
  assert.deepEqual(press({ key: 'ArrowDown', repeat: true }, 'INPUT'), PASSED);
  assert.deepEqual(
    press({ key: 'Enter', repeat: true, shiftKey: true }, 'TEXTAREA'),
    PASSED,
  );
});
