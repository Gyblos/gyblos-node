import assert from 'node:assert/strict';
import test from 'node:test';

import {
  PREVIEW_FAILURE,
  previewPaidModelsOn,
} from '../../lab/tools/desktop-preview/constants';
import {
  exampleApiRequests,
  exampleKeys,
} from '../../lab/tools/desktop-preview/example-keys';
import { previewContinueAtomic } from '../../lab/tools/desktop-preview/funding';

void test('paid models start on and stay reviewable while off', () => {
  assert.equal(previewPaidModelsOn(new URLSearchParams()), true);
  assert.equal(previewPaidModelsOn(new URLSearchParams('paid=session')), true);
  assert.equal(previewPaidModelsOn(new URLSearchParams('paid=off')), false);
});

void test('the continue limit starts unset, except where a review needs one reached', () => {
  const limit = (query: Record<string, string>) =>
    previewContinueAtomic(new URLSearchParams(query));
  assert.equal(limit({}), null);
  assert.equal(limit({ continue: '12' }), '12000000');
  assert.equal(limit({ continue: 'text' }), null);
  assert.equal(limit({ review: PREVIEW_FAILURE.CONTINUE_LIMIT }), '5000000');
});

void test('example API requests add up to what each example key spent', () => {
  const now = Date.now();
  const requests = exampleApiRequests(now);
  assert.ok(requests.length > 0);
  assert.ok(requests.every((request) => request.at < now));
  for (const key of exampleKeys(false)) {
    const spent = requests
      .filter((request) => request.keyId === key.id)
      .reduce((sum, request) => sum + BigInt(request.chargeAtomic), 0n);
    assert.equal(String(spent), key.spentAtomic, key.name);
  }
});
