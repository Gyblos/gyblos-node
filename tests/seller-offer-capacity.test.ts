import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { parseNodeConfig, parseTomlDocument } from '@gyblos/node/node-config';
import { sellerCapacity } from '@gyblos/node/node-config-limits';
import { sellerSettings } from '@gyblos/node/seller-settings';

import { createValidator } from './support/json-schema';
import {
  BASE,
  FREE_SELLER_OFFER,
  offer,
  SCHEMA_PATH,
} from './support/node-config-fixtures';

const schema: unknown = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8'));
assert.ok(schema && typeof schema === 'object' && !Array.isArray(schema));
const validate = createValidator({ ...schema });
const settings = (text: string) => {
  const parsed = parseNodeConfig(BASE + text);
  assert.ok(parsed.ok, JSON.stringify(!parsed.ok && parsed.issues));
  return {
    parsed: parsed.config.offers,
    ...sellerSettings(parsed.config, {}, { paidSelling: true }),
  };
};
const promotion = (extra: string) =>
  offer({ model: 'qwen3:0.6b', extra: '[offers.promotions]\n' + extra });
const enabled = 'accepts_gyblos_credits = true';
const disabled = 'accepts_gyblos_credits = false';
const budget = (value: string) => 'daily_budget_usd = ' + value;
const cap = (value: string) => 'max_concurrent_requests = ' + value;
const priced = (limit: string) =>
  offer({
    model: 'qwen3:1.7b',
    engine:
      '{ kind = "openai", url = "http://127.0.0.1:8000/v1", context_tokens = 8192 }',
    extra: cap(limit),
  });
function accepted(text: string, valid: boolean) {
  const toml = BASE + text;
  const document = parseTomlDocument(toml);
  assert.ok(document.ok);
  const parsed = parseNodeConfig(toml);
  assert.equal(parsed.ok, valid, text);
  assert.equal(validate(document.document), valid, text);
}

void test('offer limits size transport operations without enabling a larger default on other offers', () => {
  const config = settings(priced('5') + FREE_SELLER_OFFER);
  assert.equal(config.parsed[0]!.maxConcurrentRequests, 5);
  assert.equal(config.offers[0]!.offer.maxConcurrentRequests, 5);
  assert.equal(config.offers[1]!.offer.maxConcurrentRequests, undefined);
  assert.equal(config.limits.maxConcurrentRequests, undefined);
  assert.equal(config.limits.transport.maxConcurrent, 12);
  const capacity = sellerCapacity(
    config.limits,
    config.offers.map((item) => item.offer),
  );
  assert.equal(capacity.requests, 6);
  assert.equal(capacity.operations, 12);
  assert.equal(capacity.perOffer, 1);
});

void test('a seller-wide cap clips larger offer caps without rewriting the parsed input', () => {
  const config = settings(
    '[limits]\n' + cap('3') + '\n' + priced('5') + FREE_SELLER_OFFER + cap('2'),
  );
  assert.equal(config.parsed[0]!.maxConcurrentRequests, 5);
  assert.deepEqual(
    config.offers.map((item) => item.offer.maxConcurrentRequests),
    [3, 2],
  );
  assert.equal(config.limits.transport.maxConcurrent, 6);
});

void test('offer limits share the default pool without an explicit seller limit', () => {
  const upper = BATCH_SESSION_DEFAULTS.maxSessions;
  const config = settings(priced(String(upper)) + FREE_SELLER_OFFER + cap('1'));
  const capacity = sellerCapacity(
    config.limits,
    config.offers.map((item) => item.offer),
  );
  assert.equal(capacity.requests, upper);
  for (let count = 0; count < upper; count++) assert.ok(capacity.slots?.take());
  assert.equal(capacity.slots?.take(), undefined);
});

void test('a larger seller limit preserves model overrides and bounds the connection pool', () => {
  const root = '[limits]\n' + cap('500') + '\n';
  const offers = priced('16') + FREE_SELLER_OFFER;
  accepted(root + offers, true);
  accepted(root + priced('17'), false);
  accepted('[limits]\n' + cap('501') + '\n' + offers, false);
  const config = settings(root + offers);
  const capacity = sellerCapacity(
    config.limits,
    config.offers.map((item) => item.offer),
  );
  assert.equal(config.offers[0]!.offer.maxConcurrentRequests, 16);
  assert.equal(capacity.perOffer, 500);
  assert.equal(capacity.requests, 500);
  assert.equal(capacity.paidStreams, 500);
  assert.equal(capacity.operations, 32);
  assert.equal(config.limits.transport.maxConnections, 64);
  for (const count of [47, 48]) {
    const text = root + 'max_connections = ' + count + '\n' + offers;
    assert.equal(parseNodeConfig(BASE + text).ok, count === 48);
  }
});

void test('promotion budgets are private exact positive USD micros on paid listings only', () => {
  for (const [amount, micros] of [
    ['20', 20000000],
    ['0.000001', 1],
    ['10.123456', 10123456],
    ['9007199254.740991', Number.MAX_SAFE_INTEGER],
  ] as const) {
    const text = promotion(enabled + '\n' + budget(JSON.stringify(amount)));
    accepted(text, true);
    const config = settings(text);
    assert.equal(config.parsed[0]!.promotionBudgetUsdMicros, micros);
    assert.equal(config.offers[0]!.offer.promotionBudgetUsdMicros, micros);
    assert.equal('promotionBudgetUsdMicros' in config.offers[0]!.engine, false);
  }
  for (const text of [promotion(disabled), promotion(''), priced('1')]) {
    accepted(text, true);
    assert.equal(
      'promotionBudgetUsdMicros' in settings(text).offers[0]!.offer,
      false,
    );
  }
  assert.equal(
    parseNodeConfig(
      BASE + promotion(enabled + '\n' + budget('"9007199254.740992"')),
    ).ok,
    false,
  );
});

void test('seller schema and validator reject invalid capacity, unsafe funding defaults and secret-looking input', () => {
  for (const value of ['0', '-1', '17', '2.0', '"4"', 'true'])
    accepted(priced(value), false);
  for (const value of ['1', '16']) accepted(priced(value), true);
  for (const value of [
    '0',
    '20.0',
    '"0"',
    '"0.0000001"',
    '"-1"',
    '"01"',
    '"2e3"',
    '" 20"',
    '"1."',
    '"0.00"',
    '"10000000000"',
  ])
    accepted(promotion(enabled + '\n' + budget(value)), false);
  for (const text of [
    promotion(enabled),
    promotion(budget('"20"')),
    promotion(disabled + '\n' + budget('"20"')),
    promotion('accepts_gyblos_credits = 1'),
    promotion('unexpected = true'),
    FREE_SELLER_OFFER +
      '[offers.promotions]\n' +
      enabled +
      '\n' +
      budget('"20"'),
  ])
    accepted(text, false);
  const invalid = parseNodeConfig(
    BASE + promotion(enabled + '\n' + budget('"secret-canary"')),
  );
  assert.ok(!invalid.ok);
  assert.equal(
    invalid.issues[0]?.path,
    'offers[0].promotions.daily_budget_usd',
  );
  assert.ok(!JSON.stringify(invalid.issues).includes('secret-canary'));
});

void test('model-derived limits require three connections per simultaneous request', () => {
  const limits = (key: string, amount: number, offers = priced('5')) =>
    parseNodeConfig(BASE + '[limits]\n' + key + ' = ' + amount + '\n' + offers);
  for (const [key, value] of [
    ['max_connections', 1],
    ['max_connections', 14],
    ['global_requests_per_minute', 449],
  ] as const) {
    const parsed = limits(key, value);
    assert.ok(!parsed.ok, key);
    assert.equal(parsed.issues[0]?.code, 'INVALID_LIMIT');
    assert.equal(parsed.issues[0]?.path, 'limits.' + key);
  }
  assert.ok(limits('max_connections', 15).ok);
  assert.ok(limits('global_requests_per_minute', 450).ok);
  const mixed = priced('5') + FREE_SELLER_OFFER;
  assert.equal(limits('max_connections', 17, mixed).ok, false);
  assert.ok(limits('max_connections', 18, mixed).ok);
  assert.ok(limits('max_connections', 1, FREE_SELLER_OFFER).ok);
  assert.ok(
    limits('max_connections', 9, 'max_concurrent_requests = 3\n' + priced('5'))
      .ok,
  );
});
