import assert from 'node:assert/strict';
import test from 'node:test';

import { parseCreditConfig } from '@gyblos/free-credits/config';
import { CREDIT_DEFAULTS } from '@gyblos/free-credits/constants';

import { DAY_MS, gyblos, seller } from './support/free-credits-fixture';

function omit(vars: Record<string, string>, name: string) {
  const copy = { ...vars };
  Reflect.deleteProperty(copy, name);
  return copy;
}

const REQUIRED = {
  CREDIT_GITHUB_CLIENT_ID: 'Iv1.synthetic',
  CREDIT_GRANT_PUBLIC_KEY: gyblos.address,
  CREDIT_TOKEN_PRICE_USD_MICROS_PER_MILLION: '5000000',
};

void test('only the required vars are needed; every limit takes its documented default', () => {
  const config = parseCreditConfig(REQUIRED);
  assert.ok(config);
  assert.equal(config.grantValueUsdMicros, 10_000_000);
  assert.equal(config.grantTtlMs, 30 * DAY_MS);
  assert.equal(config.dailyClaimCap, 50);
  assert.equal(config.minAccountAgeMonths, 6);
  assert.deepEqual(config.designatedSellers, []);
  assert.equal(config.tokenPriceUsdMicrosPerMillion, 5_000_000);
  assert.equal(config.grantValueUsdMicros, CREDIT_DEFAULTS.grantValueUsdMicros);
});

void test('the token price has no default, so a missing price fails closed', () => {
  assert.equal(
    parseCreditConfig(
      omit(REQUIRED, 'CREDIT_TOKEN_PRICE_USD_MICROS_PER_MILLION'),
    ),
    null,
  );
});

void test('each limit overrides its default from a plain integer var', () => {
  const config = parseCreditConfig({
    ...REQUIRED,
    CREDIT_GRANT_VALUE_USD_MICROS: '20000000',
    CREDIT_GRANT_TTL_DAYS: '14',
    CREDIT_DAILY_CLAIM_CAP: '500',
    CREDIT_MIN_ACCOUNT_AGE_MONTHS: '12',
  });
  assert.ok(config);
  assert.equal(config.grantValueUsdMicros, 20_000_000);
  assert.equal(config.grantTtlMs, 14 * DAY_MS);
  assert.equal(config.dailyClaimCap, 500);
  assert.equal(config.minAccountAgeMonths, 12);
});

void test('limits that are not plain positive integers, or exceed their maximum, are refused', () => {
  for (const [name, value] of [
    ['CREDIT_DAILY_CLAIM_CAP', '0'],
    ['CREDIT_DAILY_CLAIM_CAP', '50.5'],
    ['CREDIT_DAILY_CLAIM_CAP', 'fifty'],
    ['CREDIT_GRANT_TTL_DAYS', '-1'],
    ['CREDIT_GRANT_TTL_DAYS', '366'],
    ['CREDIT_GRANT_VALUE_USD_MICROS', '1e7'],
    ['CREDIT_MIN_ACCOUNT_AGE_MONTHS', '0'],
    ['CREDIT_MIN_ACCOUNT_AGE_MONTHS', '121'],
    ['CREDIT_TOKEN_PRICE_USD_MICROS_PER_MILLION', '0'],
  ] as const)
    assert.equal(parseCreditConfig({ ...REQUIRED, [name]: value }), null, name);
});

void test('designated sellers are a trimmed comma list of public addresses', () => {
  const config = parseCreditConfig({
    ...REQUIRED,
    CREDIT_DESIGNATED_SELLERS: ` ${seller.address} , ${gyblos.address} `,
  });
  assert.deepEqual(config?.designatedSellers, [seller.address, gyblos.address]);
});

void test('an invalid designated seller or grant public key fails closed', () => {
  assert.equal(
    parseCreditConfig({
      ...REQUIRED,
      CREDIT_DESIGNATED_SELLERS: 'not-an-address',
    }),
    null,
  );
  assert.equal(
    parseCreditConfig({
      ...REQUIRED,
      CREDIT_GRANT_PUBLIC_KEY: 'not-an-address',
    }),
    null,
  );
});

void test('a missing GitHub client id or grant public key fails closed', () => {
  assert.equal(
    parseCreditConfig(omit(REQUIRED, 'CREDIT_GITHUB_CLIENT_ID')),
    null,
  );
  assert.equal(
    parseCreditConfig(omit(REQUIRED, 'CREDIT_GRANT_PUBLIC_KEY')),
    null,
  );
});

void test('a grant whose budget is zero tokens or above the protocol maximum fails closed', () => {
  assert.equal(
    parseCreditConfig({
      ...REQUIRED,
      CREDIT_GRANT_VALUE_USD_MICROS: '1',
    }),
    null,
  );
  assert.equal(
    parseCreditConfig({
      ...REQUIRED,
      CREDIT_GRANT_VALUE_USD_MICROS: '999999999999999',
      CREDIT_TOKEN_PRICE_USD_MICROS_PER_MILLION: '1',
    }),
    null,
  );
});
