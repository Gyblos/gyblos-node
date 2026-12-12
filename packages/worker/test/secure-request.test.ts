import assert from 'node:assert/strict';
import test from 'node:test';

import { isSecureRequest } from '@gyblos/worker/secure-request';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

void test('https is always accepted; plain http only for a loopback host in development', () => {
  assert.equal(
    isSecureRequest('https://collector.test/x', false, LOOPBACK),
    true,
  );
  assert.equal(
    isSecureRequest('http://localhost:8787/x', true, LOOPBACK),
    true,
  );
  assert.equal(isSecureRequest('http://[::1]:8787/x', true, LOOPBACK), true);
  assert.equal(
    isSecureRequest('http://localhost:8787/x', false, LOOPBACK),
    false,
  );
  assert.equal(
    isSecureRequest('http://collector.test/x', true, LOOPBACK),
    false,
  );
});

void test('lookalike hosts are not loopback', () => {
  assert.equal(
    isSecureRequest('http://localhost.evil.example/x', true, LOOPBACK),
    false,
  );
  assert.equal(
    isSecureRequest('http://localhost@evil.example/x', true, LOOPBACK),
    false,
  );
  assert.equal(
    isSecureRequest('http://[::ffff:127.0.0.1]/x', true, LOOPBACK),
    false,
  );
});
