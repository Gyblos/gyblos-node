import assert from 'node:assert/strict';
import { glob, readFile } from 'node:fs/promises';
import test from 'node:test';

import ts from 'typescript';

import { BUYER_LOGIN_KEYS } from '@gyblos/config/buyer-auth';
import {
  WELCOME_GRANT_PUBLIC_KEY,
  WELCOME_NODES,
} from '@gyblos/config/desktop-login';
import { parseCreditConfig } from '@gyblos/free-credits/config';
import { CREDIT_DEFAULTS, CREDIT_VARS } from '@gyblos/free-credits/constants';
import {
  creditOfferDigest,
  WELCOME_OFFER_DIGEST,
} from '@gyblos/protocol/free-credit';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';

import { gyblos, ORIGIN, seller } from './support/free-credits-fixture';

function omit(vars: Record<string, string>, name: string) {
  const copy = { ...vars };
  Reflect.deleteProperty(copy, name);
  return copy;
}

const REQUIRED = {
  CREDIT_AUTH_PUBLIC_KEY: seller.address,
  CREDIT_GRANT_PUBLIC_KEY: gyblos.address,
};

void test('only the required vars are needed; every limit takes its documented default', () => {
  const config = parseCreditConfig(REQUIRED);
  assert.ok(config);
  assert.equal(config.grantValueUsdMicros, 5_000_000);
  assert.equal(config.claimCap, 100);
  assert.equal(config.minAccountAgeMonths, 6);
  assert.deepEqual(config.designatedSellers, []);
  assert.equal(config.grantValueUsdMicros, CREDIT_DEFAULTS.grantValueUsdMicros);
});

void test('model eligibility defaults to the five welcome models and rejects malformed overrides', () => {
  assert.deepEqual(parseCreditConfig(REQUIRED)?.models, [
    'qwen3.8-flash',
    'deepseek-v4.1-flash-1214',
    'qwen4-35b-a3b',
    'glm-5.2',
    'deepseek-v4-pro-0813',
  ]);
  assert.deepEqual(
    parseCreditConfig({ ...REQUIRED, CREDIT_MODELS: 'a, b' })?.models,
    ['a', 'b'],
  );
  for (const value of ['', 'a,a', 'a,', 'bad value'])
    assert.equal(
      parseCreditConfig({ ...REQUIRED, CREDIT_MODELS: value }),
      null,
    );
});
void test('each limit overrides its default from a plain integer var', () => {
  const config = parseCreditConfig({
    ...REQUIRED,
    CREDIT_GRANT_VALUE_USD_MICROS: '20000000',
    CREDIT_CLAIM_CAP: '500',
    CREDIT_MIN_ACCOUNT_AGE_MONTHS: '12',
  });
  assert.ok(config);
  assert.equal(config.grantValueUsdMicros, 20_000_000);
  assert.equal(config.claimCap, 500);
  assert.equal(config.minAccountAgeMonths, 12);
});

void test('limits that are not plain positive integers, or exceed their maximum, are refused', () => {
  for (const [name, value] of [
    ['CREDIT_CLAIM_CAP', '0'],
    ['CREDIT_CLAIM_CAP', '50.5'],
    ['CREDIT_CLAIM_CAP', 'fifty'],
    ['CREDIT_GRANT_VALUE_USD_MICROS', '1e7'],
    ['CREDIT_MIN_ACCOUNT_AGE_MONTHS', '0'],
    ['CREDIT_MIN_ACCOUNT_AGE_MONTHS', '121'],
  ] as const)
    assert.equal(parseCreditConfig({ ...REQUIRED, [name]: value }), null, name);
});

void test('designated sellers are a trimmed comma list of public addresses', () => {
  const config = parseCreditConfig({
    ...REQUIRED,
    CREDIT_MODELS: 'a,b',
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

void test('a missing authentication public key or grant public key fails closed', () => {
  assert.equal(
    parseCreditConfig(omit(REQUIRED, 'CREDIT_AUTH_PUBLIC_KEY')),
    null,
  );
  assert.equal(
    parseCreditConfig(omit(REQUIRED, 'CREDIT_GRANT_PUBLIC_KEY')),
    null,
  );
});

void test('zero and unsafe grant values fail closed', () => {
  for (const value of ['0', '9007199254740992'])
    assert.equal(
      parseCreditConfig({ ...REQUIRED, CREDIT_GRANT_VALUE_USD_MICROS: value }),
      null,
    );
});

void test('the operator table documents every welcome credit setting', async () => {
  const page = await readFile(
    new URL('../docs/free-credits.md', import.meta.url),
    'utf8',
  );
  assert.match(page, /Its payload fields[^.]+`offerDigest`/u);
  const section =
    page.split('## Configuration')[1]?.split('## Bindings')[0] ?? '';
  const names = Array.from(
    section.matchAll(/^\|\s*`(CREDIT_[A-Z_]+)`/gmu),
    (match) => match[1],
  );
  const modelRow = section
    .split('\n')
    .find(
      (line) => line.split('|')[1]?.trim() === '`' + CREDIT_VARS.MODELS + '`',
    );
  assert.equal(
    modelRow?.split('|')[3]?.trim(),
    '`' + CREDIT_DEFAULTS.models.join(',') + '`',
  );
  assert.deepEqual(names.sort(), Object.values(CREDIT_VARS).sort());
});

void test('the auth guide describes the explicit claim action', async () => {
  const page = await readFile(
    new URL('../docs/buyer-auth.md', import.meta.url),
    'utf8',
  );
  assert.match(page, /AUTH_CREDITS/u);
  assert.match(page, /no\s+grant\s+is\s+claimed/iu);
});

void test('credit rate limit namespaces are isolated from other Workers in every environment', async () => {
  const ids = new Set<string>();
  for await (const file of glob('apps/*/wrangler.jsonc')) {
    const source = await readFile(file, 'utf8');
    for (const [, id] of source.matchAll(/"namespace_id"\s*:\s*"([0-9]+)"/gu)) {
      assert.ok(id && !ids.has(id), file + ' repeats namespace ' + id);
      ids.add(id);
    }
  }
  assert.ok(ids.size);
});

async function wrangler(app: string, ...path: string[]) {
  const { config: raw, error } = ts.parseConfigFileTextToJson(
    'wrangler.jsonc',
    await readFile(
      new URL('../apps/' + app + '/wrangler.jsonc', import.meta.url),
      'utf8',
    ),
  );
  assert.equal(error, undefined);
  let value: unknown = raw;
  for (const key of path) {
    assert.ok(value && typeof value === 'object');
    value = Object.fromEntries(Object.entries(value))[key];
  }
  return value;
}

void test('the deployed credit Worker trusts the pinned sign-in key and serves the seller origin', async () => {
  const vars = await wrangler('free-credits', 'env', 'mainnet', 'vars');
  assert.ok(vars && typeof vars === 'object');
  const terms = parseCreditConfig({ ...vars });
  assert.ok(terms, 'the committed variables are complete');
  assert.equal(terms.gateway, undefined);
  const [key] = BUYER_LOGIN_KEYS;
  assert.ok(key);
  assert.equal(
    Object.fromEntries(Object.entries(vars))[CREDIT_VARS.AUTH_PUBLIC_KEY],
    publicAddressFromHex(key.publicKey),
  );
  assert.deepEqual(await wrangler('free-credits', 'env', 'mainnet', 'routes'), [
    { pattern: new URL(ORIGIN).host, custom_domain: true },
  ]);
  const seller = await readFile(
    new URL('../packages/node/src/welcome-promotion.ts', import.meta.url),
    'utf8',
  );
  assert.ok(seller.includes("origin: '" + ORIGIN + "'"));
  const databases = await wrangler(
    'free-credits',
    'env',
    'mainnet',
    'd1_databases',
  );
  assert.ok(Array.isArray(databases));
  assert.deepEqual(
    databases.map((row: unknown) => {
      assert.ok(row && typeof row === 'object');
      const { binding, database_name: name } = Object.fromEntries(
        Object.entries(row),
      );
      return { binding, name };
    }),
    [{ binding: 'CREDITS_DB', name: 'gyblos-credits-mainnet' }],
  );
  const id = /"database_id": "([0-9a-f-]{36})"/u;
  const own = id.exec(JSON.stringify(databases, null, 1))?.[1];
  assert.ok(own);
  for await (const file of glob('apps/*/wrangler.jsonc')) {
    if (file.includes('free-credits')) continue;
    assert.ok(!(await readFile(file, 'utf8')).includes(own), file);
  }
  const named = Object.fromEntries(Object.entries(vars));
  assert.notEqual(
    named[CREDIT_VARS.GRANT_PUBLIC_KEY],
    named[CREDIT_VARS.AUTH_PUBLIC_KEY],
  );
  const mainnet = await wrangler('free-credits', 'env', 'mainnet');
  assert.ok(mainnet && typeof mainnet === 'object');
  for (const inherited of ['workers_dev', 'preview_urls', 'observability'])
    assert.ok(!(inherited in mainnet), inherited + ' stays inherited');
  assert.equal(await wrangler('free-credits', 'workers_dev'), false);
  assert.equal(await wrangler('free-credits', 'preview_urls'), false);
});

void test('sign-in reaches only the mainnet credit Worker, and no secret is committed', async () => {
  const name = await wrangler('free-credits', 'env', 'mainnet', 'name');
  assert.deepEqual(await wrangler('buyer-auth', 'services'), [
    { binding: 'AUTH_CREDITS', service: name },
  ]);
  for (const app of ['free-credits', 'buyer-auth'])
    assert.doesNotMatch(
      await readFile(
        new URL('../apps/' + app + '/wrangler.jsonc', import.meta.url),
        'utf8',
      ),
      /CREDIT_GRANT_PRIVATE_KEY|CREDIT_CLAIM_ACCESS|AUTH_SIGNING_KEY/u,
    );
});

void test('mainnet maps each Billing model to its exact seller node key', async () => {
  const value = await wrangler('free-credits', 'env', 'mainnet', 'vars');
  assert.ok(value && typeof value === 'object');
  const terms = parseCreditConfig({ ...REQUIRED, ...value });
  assert.ok(terms);
  assert.deepEqual(
    terms.models,
    WELCOME_NODES.map((entry) => entry.id),
  );
  assert.deepEqual(
    terms.designatedSellers,
    WELCOME_NODES.map((entry) => publicAddressFromHex(entry.node)),
  );
  assert.equal(terms.grantPublicKey, WELCOME_GRANT_PUBLIC_KEY);
  assert.equal(await creditOfferDigest(terms), WELCOME_OFFER_DIGEST);
});

void test('the credit service defaults and the Billing names match the models Billing offers', () => {
  assert.deepEqual(
    CREDIT_DEFAULTS.models,
    WELCOME_NODES.map((entry) => entry.id),
  );
  for (const { id, model } of WELCOME_NODES)
    assert.equal(model.toLowerCase().replaceAll(' ', '-'), id);
});
