import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  inspectPromoCode,
  PromoSettingsError,
  promoTerms,
  setPromoCode,
  withPromoCode,
} from '@gyblos/buyer/promo-settings';
import { scopedPromoCode } from '@gyblos/buyer/scoped-promo-code';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import {
  loadPromoRedemptions,
  readPromoRedemptions,
} from '@gyblos/node/promo-redemptions';
import { P2P_ROLES, PROMO_CODE } from '@gyblos/protocol/constants';

import { readBuyerConfig } from './support/buyer-config';
import { answers, home, role } from './support/buyer-init';
import { makeCode, PROMO_NOW as NOW, signerFor } from './support/promo-code';

void test('the selection config parses and rejects promo codes structurally', async () => {
  const { key, signer } = await signerFor();
  const code = await makeCode(signer, key.address);
  const base = buildBuyerInit(answers());
  const withCode = parseBuyerSelectionConfig(withPromoCode(base, code));
  assert.equal(withCode.promoCode, code);
  const removed = parseBuyerSelectionConfig(withPromoCode(base, null));
  assert.equal(removed.promoCode, undefined);
  assert.throws(() => withPromoCode(base, 'not-a-code'), PromoSettingsError);
});

void test('setPromoCode persists and removes the code in the buyer home', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const { key, signer } = await signerFor();
  const code = await makeCode(signer, key.address);
  const read = () => readBuyerConfig(fixture.path);
  await setPromoCode(fixture.environment, code);
  assert.equal((await read()).promoCode, code);
  await assert.rejects(setPromoCode(fixture.environment, 'garbage'));
  assert.equal((await read()).promoCode, code);
  await setPromoCode(fixture.environment, null);
  assert.equal((await read()).promoCode, undefined);
});

void test('promoTerms reports only the terms, never the token, for the desktop bridge', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  assert.equal(await promoTerms(fixture.environment), null);
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  assert.equal(await promoTerms(fixture.environment), null);
  const { key, signer } = await signerFor();
  const code = await makeCode(signer, key.address, 2500);
  await setPromoCode(fixture.environment, code);
  assert.deepEqual(await promoTerms(fixture.environment), {
    discountBps: 2500,
    expiresAt: NOW + 60_000,
  });
  await setPromoCode(fixture.environment, null);
  assert.equal(await promoTerms(fixture.environment), null);
});

void test('gyblos buyer code saves and removes the code through the CLI', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const { key, signer } = await signerFor();
  const code = await makeCode(signer, key.address);
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', 'code', ...args],
      { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
    );
  const read = () => readBuyerConfig(fixture.path);
  const saved = run(code);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal((await read()).promoCode, code);
  assert.ok(!saved.stdout.includes(code));
  assert.equal(run('off').status, 0);
  assert.equal((await read()).promoCode, undefined);
});

void test('inspectPromoCode shows the signed terms locally and only for the right owner', async () => {
  const { key, signer } = await signerFor();
  const other = await signerFor();
  const code = await makeCode(signer, key.address, 5000);
  const seen = await inspectPromoCode(code, key.address, NOW);
  assert.equal(seen?.discountBps, 5000);
  assert.equal(seen?.expiresAt, NOW + 60_000);
  assert.equal(await inspectPromoCode(code, other.key.address, NOW), undefined);
  assert.equal(
    await inspectPromoCode(code, key.address, NOW + 60_000),
    undefined,
  );
});

void test('the seller redemption file binds one buyer per nonce across reloads', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'promo-redemptions-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: join(directory, 'home') };
  await mkdir(rolePathIn(environment, P2P_ROLES.SELLER, ''), {
    recursive: true,
    mode: 0o700,
  });
  const ledger = await loadPromoRedemptions(environment);
  const nonce = 'ef'.repeat(PROMO_CODE.nonceBytes);
  const buyerA = 'a'.repeat(64);
  assert.equal(ledger.redeem(nonce, buyerA), true);
  const file = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptions,
  );
  const lock = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptionsLock,
  );
  await t.waitFor(
    async () => {
      await access(file);
      await assert.rejects(access(lock), { code: 'ENOENT' });
    },
    { timeout: 2_000 },
  );
  assert.equal((await readPromoRedemptions(environment))[nonce], buyerA);
  const reloaded = await loadPromoRedemptions(environment);
  assert.equal(reloaded.bound(nonce), buyerA);
  assert.equal(reloaded.redeem(nonce, 'b'.repeat(64)), false);
  assert.equal(reloaded.redeem(nonce, buyerA), true);
});

void test('the buyer scopes a saved code to sellers of its signing owner', async () => {
  const { key, signer } = await signerFor();
  const other = await signerFor();
  const code = await makeCode(signer, key.address);
  assert.equal(await scopedPromoCode(code, key.address, NOW), code);
  assert.equal(await scopedPromoCode(code, other.key.address, NOW), undefined);
  assert.equal(await scopedPromoCode('garbage', key.address, NOW), undefined);
  assert.equal(
    await scopedPromoCode(code, key.address, NOW + 60_000),
    undefined,
  );
});

void test('a corrupt redemption file fails closed instead of loading empty', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'promo-corrupt-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: join(directory, 'home') };
  const dir = rolePathIn(environment, P2P_ROLES.SELLER, '');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(
    rolePathIn(
      environment,
      P2P_ROLES.SELLER,
      ROLE_FILES.sellerPromoRedemptions,
    ),
    '{not json',
  );
  await assert.rejects(loadPromoRedemptions(environment));
});
