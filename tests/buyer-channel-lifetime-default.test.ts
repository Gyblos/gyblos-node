import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';

import { setBuyerMaxChannels } from '@gyblos/buyer/auto-settings';
import { prepareDesktopBuyer } from '@gyblos/buyer/desktop-startup';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import {
  BATCH_SESSION_DEFAULTS,
  BUYER_SESSION_DEFAULT_POLICY,
} from '@gyblos/config/batch-session';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { acquireProcessLock } from '@gyblos/runtime/private-file';

import { readBuyerConfig } from './support/buyer-config';
import { answers, home, role } from './support/buyer-init';

type Config = ReturnType<typeof buildBuyerInit>;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const NEW_DEFAULT_LIFETIME_MS = 24 * HOUR_MS - 10 * MINUTE_MS;
const OLD_SETUP_LIFETIME_MS = 3_600_000;

async function setupHome(t: TestContext, lifetimeMs: number) {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const text = await readFile(fixture.path, 'utf8');
  await writeFile(
    fixture.path,
    text.replace(/^lifetime_ms = \d+$/m, `lifetime_ms = ${lifetimeMs}`),
  );
  return fixture;
}

function desktopOptions(environment: Record<string, string>) {
  return {
    environment,
    prepareRole: async () => assert.fail('The buyer home already exists'),
  };
}

void test('the default buyer lifetime leaves a clock margin under the seller limit', () => {
  assert.equal(
    BUYER_SESSION_DEFAULT_POLICY.lifetimeMs,
    NEW_DEFAULT_LIFETIME_MS,
  );
  const sellerNow = 1_000_000_000;
  const buyerNow = sellerNow + 10 * MINUTE_MS;
  assert.ok(
    buyerNow + BUYER_SESSION_DEFAULT_POLICY.lifetimeMs <=
      sellerNow + BATCH_SESSION_DEFAULTS.maxLifetimeMs,
  );
});

void test('an ordinary desktop start moves the one-hour setup lifetime to the default', async (t) => {
  const fixture = await setupHome(t, OLD_SETUP_LIFETIME_MS);
  await prepareDesktopBuyer(desktopOptions(fixture.environment));
  const saved = await readBuyerConfig<Config>(fixture.path);
  assert.equal(saved.session.lifetimeMs, NEW_DEFAULT_LIFETIME_MS);
});

void test('an ordinary desktop start with the one-hour setup lifetime still starts while a settings command holds the lock', async (t) => {
  const fixture = await setupHome(t, OLD_SETUP_LIFETIME_MS);
  const lock = await acquireProcessLock(
    rolePathIn(fixture.environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  try {
    await prepareDesktopBuyer(desktopOptions(fixture.environment));
  } finally {
    await lock.release();
  }
  const kept = await readBuyerConfig<Config>(fixture.path);
  assert.equal(kept.session.lifetimeMs, OLD_SETUP_LIFETIME_MS);
  await prepareDesktopBuyer(desktopOptions(fixture.environment));
  const saved = await readBuyerConfig<Config>(fixture.path);
  assert.equal(saved.session.lifetimeMs, NEW_DEFAULT_LIFETIME_MS);
});

void test('an ordinary desktop start with the one-hour setup lifetime fails when its init lock cannot be used', async (t) => {
  const fixture = await setupHome(t, OLD_SETUP_LIFETIME_MS);
  await mkdir(
    rolePathIn(fixture.environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock),
  );
  await assert.rejects(
    prepareDesktopBuyer(desktopOptions(fixture.environment)),
    { code: 'PRIVATE_FILE_UNAVAILABLE' },
  );
  const kept = await readBuyerConfig<Config>(fixture.path);
  assert.equal(kept.session.lifetimeMs, OLD_SETUP_LIFETIME_MS);
});

void test('a desktop maximum change moves the one-hour setup lifetime to the default', async (t) => {
  const fixture = await setupHome(t, OLD_SETUP_LIFETIME_MS);
  await prepareDesktopBuyer(desktopOptions(fixture.environment), '20000');
  const saved = await readBuyerConfig<Config>(fixture.path);
  assert.equal(saved.session.lifetimeMs, NEW_DEFAULT_LIFETIME_MS);
  assert.equal(saved.request.maxAtomic, '20000');
});

void test('a desktop start keeps a lifetime that is not the one-hour setup value', async (t) => {
  const fixture = await setupHome(t, 600_000);
  await prepareDesktopBuyer(desktopOptions(fixture.environment));
  const saved = await readBuyerConfig<Config>(fixture.path);
  assert.equal(saved.session.lifetimeMs, 600_000);
});

void test('a command-line settings save keeps an explicit one-hour lifetime', async (t) => {
  const fixture = await setupHome(t, OLD_SETUP_LIFETIME_MS);
  await setBuyerMaxChannels(fixture.environment, 2);
  const saved = await readBuyerConfig<Config>(fixture.path);
  assert.equal(saved.session.lifetimeMs, OLD_SETUP_LIFETIME_MS);
});
