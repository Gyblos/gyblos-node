// Seller financial session capacity comes from config.toml without changing transport or generation limits.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { NODE_CONFIG_ISSUE_CODES } from '@gyblos/node/constants';
import { parseNodeConfig, parseTomlDocument } from '@gyblos/node/node-config';
import { sellerSettings } from '@gyblos/node/seller-settings';

import { createValidator } from './support/json-schema';
import {
  BASE,
  FREE_SELLER_OFFER,
  SCHEMA_PATH,
} from './support/node-config-fixtures';

function configured(value = '') {
  const parsed = parseNodeConfig(
    `${BASE}${FREE_SELLER_OFFER}${value ? `[limits]\nmax_sessions = ${value}\n` : ''}`,
  );
  assert.ok(parsed.ok);
  return {
    config: parsed.config,
    limits: sellerSettings(parsed.config, {}).limits,
  };
}

void test('seller financial sessions default to the canonical sixteen-session capacity', () => {
  assert.equal(BATCH_SESSION_DEFAULTS.maxSessions, 16);
  assert.partialDeepStrictEqual(configured().limits, {
    maxSessions: BATCH_SESSION_DEFAULTS.maxSessions,
  });
});

void test('config.toml accepts seller max_sessions within the existing financial bound', () => {
  for (const value of ['1', '16']) {
    const current = configured(value);
    assert.deepEqual(current.config.limits, { maxSessions: Number(value) });
    assert.partialDeepStrictEqual(current.limits, {
      maxSessions: Number(value),
    });
  }
});

void test('max_sessions changes neither connection quotas nor free-generation admission', () => {
  const before = configured().limits;
  const after = configured('2').limits;
  assert.deepEqual(after.transport, before.transport);
  assert.equal(after.maxFreeBuyers, before.maxFreeBuyers);
});

void test('max_sessions rejects zero, excessive, noninteger and wrong-type values with a static field error', () => {
  for (const value of ['0', '17', '1.5', 'true', '"2"']) {
    const parsed = parseNodeConfig(
      `${BASE}${FREE_SELLER_OFFER}[limits]\nmax_sessions = ${value}\n`,
    );
    assert.equal(parsed.ok, false);
    if (!parsed.ok)
      assert.ok(
        parsed.issues.some((issue) => issue.path === 'limits.max_sessions'),
      );
  }
});

void test('the published config.toml schema accepts the same financial capacity values', () => {
  const schema: unknown = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
  assert.ok(
    schema !== null && typeof schema === 'object' && !Array.isArray(schema),
  );
  const validate = createValidator({ ...schema });
  for (const [value, accepted] of [
    ['1', true],
    ['16', true],
    ['0', false],
    ['17', false],
    ['1.5', false],
    ['"2"', false],
  ] as const) {
    const parsed = parseTomlDocument(
      `${BASE}${FREE_SELLER_OFFER}[limits]\nmax_sessions = ${value}\n`,
    );
    assert.ok(parsed.ok);
    assert.equal(validate(parsed.document), accepted);
  }
});

const sessionConfig = (value: string) =>
  `${BASE}${FREE_SELLER_OFFER}[limits]\nsession_window = ${value}\n`;

void test('session_window sets only the negotiated payment window even above the generation limit', () => {
  const defaults = configured().limits;
  assert.ok(!Object.hasOwn(defaults, 'sessionWindow'));
  for (const sessionWindow of [2, BATCH_SESSION_DEFAULTS.maxActiveRequests]) {
    const parsed = parseNodeConfig(sessionConfig(String(sessionWindow)));
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.config.limits, { sessionWindow });
    assert.deepEqual(sellerSettings(parsed.config, {}).limits, {
      ...defaults,
      sessionWindow,
    });
  }
});

void test('session_window rejects invalid widths at the operator field', () => {
  const above = BATCH_SESSION_DEFAULTS.maxActiveRequests + 1;
  for (const [values, code] of [
    [['-1', '0', '1', String(above)], NODE_CONFIG_ISSUE_CODES.INVALID_LIMIT],
    [['2.5', 'true', '"2"'], NODE_CONFIG_ISSUE_CODES.WRONG_TYPE],
  ] as const) {
    for (const value of values) {
      const parsed = parseNodeConfig(sessionConfig(value));
      assert.ok(!parsed.ok, value);
      assert.deepEqual(
        parsed.issues.map(({ path, code }) => ({ path, code })),
        [{ path: 'limits.session_window', code }],
      );
    }
  }
});

void test('the seller schema enforces the same explicit session window range', () => {
  const schema: unknown = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
  assert.ok(schema && typeof schema === 'object' && !Array.isArray(schema));
  const validate = createValidator({ ...schema });
  const maximum = BATCH_SESSION_DEFAULTS.maxActiveRequests;
  for (const [value, accepted] of [
    ['1', false],
    ['2', true],
    [String(maximum), true],
    [String(maximum + 1), false],
    ['2.5', false],
    ['"2"', false],
  ] as const) {
    const parsed = parseTomlDocument(sessionConfig(value));
    assert.ok(parsed.ok);
    assert.equal(validate(parsed.document), accepted, value);
  }
});
