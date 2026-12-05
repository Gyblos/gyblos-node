import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createSignableMessage, generateKeyPairSigner } from '@solana/kit';

import {
  inspectPromoCode,
  PromoSettingsError,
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
  const expiresAt = Date.now() + 60_000;
  assert.equal(await ledger.redeem(nonce, buyerA, expiresAt), true);
  const file = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptions,
  );
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8'))[nonce], {
    buyerNodeId: buyerA,
    expiresAt,
  });
  const reloaded = await loadPromoRedemptions(environment);
  assert.equal(await reloaded.redeem(nonce, 'b'.repeat(64), expiresAt), false);
  assert.equal(await reloaded.redeem(nonce, buyerA, expiresAt), true);
});

void test('a full ledger preserves the original buyers and diagnoses a new redemption', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'promo-cap-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: directory };
  await mkdir(rolePathIn(environment, P2P_ROLES.SELLER, ''), {
    recursive: true,
    mode: 0o700,
  });
  const path = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptions,
  );
  const oldRows: Record<string, string> = {};
  const buyer = 'a'.repeat(64);
  for (let i = 0; i < 642; i++)
    oldRows[i.toString(16).padStart(PROMO_CODE.nonceBytes * 2, '0')] = buyer;
  const original = JSON.stringify(oldRows);
  await writeFile(path, original, { mode: 0o600 });
  const events: unknown[] = [];
  const ledger = await loadPromoRedemptions(environment, (record) =>
    events.push(record),
  );
  assert.equal(
    await ledger.redeem(
      'ff'.repeat(PROMO_CODE.nonceBytes),
      buyer,
      Date.now() + 60000,
    ),
    false,
  );
  assert.equal(await readFile(path, 'utf8'), original);
  const legacy = (i: number) =>
    i.toString(16).padStart(PROMO_CODE.nonceBytes * 2, '0');
  const expiresAt = Date.now() + 60_000;
  assert.equal(await ledger.redeem(legacy(0), buyer, expiresAt), true);
  assert.equal(await ledger.redeem(legacy(1), buyer, expiresAt), true);
  assert.equal(
    await ledger.redeem(legacy(1), 'b'.repeat(64), expiresAt),
    false,
  );
  assert.match(JSON.stringify(events), /PROMO_REDEMPTION_CAPACITY/);
  assert.ok(!JSON.stringify(events).includes(buyer));
});

void test('restore prunes expired rows, preserves legacy claims and serializes simultaneous new claims', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'promo-restore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const environment = { GYBLOS_HOME: dir };
  const seller = rolePathIn(environment, P2P_ROLES.SELLER, '');
  await mkdir(seller, { recursive: true, mode: 0o700 });
  const path = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptions,
  );
  const legacy = 'ab'.repeat(PROMO_CODE.nonceBytes);
  const expired = 'cd'.repeat(PROMO_CODE.nonceBytes);
  const fresh = 'ef'.repeat(PROMO_CODE.nonceBytes);
  const buyer = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  await writeFile(
    path,
    JSON.stringify({
      [legacy]: buyer,
      [expired]: { buyerNodeId: other, expiresAt: NOW },
    }),
    { mode: 0o600 },
  );
  const ledger = await loadPromoRedemptions(environment, undefined, () => NOW);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), {
    [legacy]: buyer,
  });
  assert.equal(await ledger.redeem(legacy, other, NOW + 1000), false);
  assert.deepEqual(
    await Promise.all([
      ledger.redeem(fresh, buyer, NOW + 1000),
      ledger.redeem(fresh, other, NOW + 1000),
    ]),
    [true, false],
  );
  const reloaded = await loadPromoRedemptions(
    environment,
    undefined,
    () => NOW + 1000,
  );
  assert.equal(
    await reloaded.redeem(fresh, buyer, NOW + 2000, () => false),
    false,
  );
  assert.equal(await reloaded.redeem(fresh, other, NOW + 2000), true);
  assert.equal(await reloaded.redeem(legacy, other, NOW + 2000), false);
});
