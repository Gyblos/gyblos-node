import assert from 'node:assert/strict';
import test from 'node:test';

import {
  checkJsonDepth,
  decodeUtf8,
  isJsonContentType,
  parseJson,
} from '@gyblos/worker/json';

const reject = (): never => {
  throw new Error('rejected');
};

function nested(depth: number): unknown {
  let value: unknown = 1;
  for (let level = 0; level < depth; level += 1) value = [value];
  return value;
}

void test('the JSON content type accepts application/json with an optional utf-8 charset only', () => {
  assert.equal(isJsonContentType('application/json'), true);
  assert.equal(isJsonContentType('Application/JSON; charset=UTF-8'), true);
  assert.equal(isJsonContentType('application/json; charset=utf-16'), false);
  assert.equal(isJsonContentType('application/jsonx'), false);
  assert.equal(isJsonContentType('text/plain'), false);
  assert.equal(isJsonContentType(undefined), false);
});

void test('a byte-order mark survives UTF-8 decoding and JSON parsing rejects it', () => {
  const text = decodeUtf8(new TextEncoder().encode('﻿{}'), reject);
  assert.equal(text.charCodeAt(0), 0xfeff);
  assert.throws(() => parseJson(text, reject), /rejected/);
});

void test('invalid UTF-8 is rejected before any parsing', () => {
  assert.throws(
    () => decodeUtf8(new Uint8Array([0x7b, 0xff, 0x7d]), reject),
    /rejected/,
  );
});

void test('nesting is accepted up to the depth limit and rejected one level past it', () => {
  assert.doesNotThrow(() => checkJsonDepth(nested(16), 16, reject));
  assert.throws(() => checkJsonDepth(nested(17), 16, reject), /rejected/);
});

void test('deep nesting is rejected without exhausting the stack', () => {
  assert.throws(() => checkJsonDepth(nested(200_000), 16, reject), /rejected/);
});
