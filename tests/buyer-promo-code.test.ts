import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createSignableMessage, generateKeyPairSigner } from '@solana/kit';

import { scopedPromoCode } from '@gyblos/buyer/control';
import {
  inspectPromoCode,
  PromoSettingsError,
  promoStatus,
  readPromoCode,
  setPromoCode,
  withPromoCode,
} from '@gyblos/buyer/promo-settings';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { loadPromoRedemptions } from '@gyblos/node/promo-redemptions';
import { P2P_ROLES, PROMO_CODE } from '@gyblos/protocol/constants';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import type { Signer } from '@gyblos/protocol/signing';

import { answers, home, role } from './support/buyer-init';

const NOW = 1_800_000_000_000;

async function signerFor() {
  const key = await generateKeyPairSigner();
  const signer: Signer = async (bytes) => {
    const signatures = await key.signMessages([createSignableMessage(bytes)]);
    return signatures[0]![key.address]!;
  };
  return { key, signer };
}

function makeCode(
  signer: Signer,
  owner: string,
  discountBps = 10000,
  expiresAt = NOW + 60_000,
) {
  return signPromoCode(
    {
      version: PROMO_CODE.version,
      owner,
      nonce: 'ef'.repeat(PROMO_CODE.nonceBytes),
      expiresAt,
      discountBps,
    },
    signer,
  );
}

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
  const read = async () => JSON.parse(await readFile(fixture.path, 'utf8'));
  await setPromoCode(fixture.environment, code);
  assert.equal((await read()).promoCode, code);
  await assert.rejects(setPromoCode(fixture.environment, 'garbage'));
  assert.equal((await read()).promoCode, code);
  await setPromoCode(fixture.environment, null);
  assert.equal((await read()).promoCode, undefined);
});

void test('readPromoCode reports the stored code and stays null without a buyer home', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  assert.equal(await readPromoCode(fixture.environment), null);
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  assert.equal(await readPromoCode(fixture.environment), null);
  const { key, signer } = await signerFor();
  const code = await makeCode(signer, key.address);
  await setPromoCode(fixture.environment, code);
  assert.equal(await readPromoCode(fixture.environment), code);
  await setPromoCode(fixture.environment, null);
  assert.equal(await readPromoCode(fixture.environment), null);
});

void test('promoStatus lists the saved terms for the desktop bridge', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  assert.equal(await promoStatus(fixture.environment), null);
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  assert.equal(await promoStatus(fixture.environment), null);
  const { key, signer } = await signerFor();
  const code = await makeCode(signer, key.address, 2500);
  await setPromoCode(fixture.environment, code);
  assert.deepEqual(await promoStatus(fixture.environment), {
    code,
    discountBps: 2500,
    expiresAt: NOW + 60_000,
  });
  await setPromoCode(fixture.environment, null);
  assert.equal(await promoStatus(fixture.environment), null);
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
  const read = async () => JSON.parse(await readFile(fixture.path, 'utf8'));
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
  let stored: Record<string, string> | undefined;
  for (let attempt = 0; attempt < 40 && stored === undefined; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    stored = JSON.parse(await readFile(file, 'utf8').catch(() => 'null'));
    if (stored === null) stored = undefined;
  }
  assert.equal(stored?.[nonce], buyerA);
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
