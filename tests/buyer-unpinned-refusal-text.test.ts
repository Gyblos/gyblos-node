import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { refusals } from '@gyblos/buyer/session-retirement';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';

import { none, POOL } from './support/session-retirement';

const rejected = new FreeSelectionFailure({
  ok: false,
  code: SELLER_SELECTION_CODES.PINNED_REJECTED,
});
function told(config: { pinnedNodeId?: string; chosen?: boolean }) {
  const { fail } = refusals({}, { ...POOL, ...config }, async () => [], none);
  try {
    return fail((error) => error)(rejected);
  } catch (error) {
    assert.ok(error instanceof FreeSelectionFailure);
    return error.decision.code;
  }
}

void test('a question that waited for a seller that stopped answering is not told that it pinned one', () => {
  assert.equal(told({}), SELLER_SELECTION_CODES.NO_CANDIDATES);
});

void test('a question for a seller the person pinned or chose keeps the pinned refusal', () => {
  for (const config of [{ pinnedNodeId: 'A' }, { chosen: true }])
    assert.equal(told(config), SELLER_SELECTION_CODES.PINNED_REJECTED);
});
