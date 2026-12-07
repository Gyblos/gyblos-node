// Explicit user consent upgrades only the managed buyer's local policy.
import assert from 'node:assert/strict';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { prepareDesktopBuyer } from '@gyblos/buyer/desktop-startup';
import { FILE_MODES, rolePathIn } from '@gyblos/config';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { readBuyerConfig, writeBuyerConfigRaw } from './support/buyer-config';
import { answers, home, role } from './support/buyer-init';

type Settings = Record<string, unknown>;

function table(value: unknown): Record<string, unknown> {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

const read = (path: string) => readBuyerConfig<Settings>(path);

void test('desktop applies an exact paid maximum and restores channel defaults for a legacy profile', async (t) => {
  const f = await home();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const options = {
    environment: f.environment,
    prepareRole: async () => role(),
  };
  await prepareDesktopBuyer(options);
  const { session: _session, ...rest } = await read(f.path);
  const legacy = {
    ...rest,
    request: { ...table(rest.request), maxAtomic: '1' },
  };
  await writeBuyerConfigRaw(f.path, legacy);
  const maximum = '9007199254740993';
  await prepareDesktopBuyer(options, maximum);
  const updated = await read(f.path);
  assert.deepEqual(updated, {
    ...legacy,
    request: { ...table(legacy.request), maxAtomic: maximum },
    session: {
      ...BUYER_SESSION_DEFAULT_POLICY,
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
});
void test('invalid desktop paid maxima never rewrite the profile', async (t) => {
  const f = await home();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const options = {
    environment: f.environment,
    prepareRole: async () => role(),
  };
  await prepareDesktopBuyer(options);
  const previous = await readFile(f.path, 'utf8');
  for (const amount of ['0', '00', '1.1', '18446744073709551616', '-1']) {
    await assert.rejects(prepareDesktopBuyer(options, amount));
    assert.equal(await readFile(f.path, 'utf8'), previous);
  }
});

void test('desktop repairs an undersized deposit after confirmation and keeps independent pool limits', async (t) => {
  const f = await home();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const options = {
    environment: f.environment,
    prepareRole: async () => role(),
  };
  await prepareDesktopBuyer(options);
  const policy = await read(f.path);
  const session: Record<string, unknown> = {
    ...table(policy.session),
    depositAtomic: '1',
    totalDepositAtomic: '2000000',
  };
  delete session.renewalBudgetAtomic;
  delete session.whenExhausted;
  await writeBuyerConfigRaw(f.path, { ...policy, session });
  await prepareDesktopBuyer(options, '20000');
  assert.deepEqual(table((await read(f.path)).session), {
    depositAtomic: BUYER_SESSION_DEFAULT_POLICY.depositAtomic,
    lifetimeMs: BUYER_SESSION_DEFAULT_POLICY.lifetimeMs,
    totalDepositAtomic: '2000000',
  });
  const corrupt = { ...policy, session };
  session.lifetimeMs = 'corrupt';
  const corrupted = serializeBuyerConfigDocument(corrupt);
  await writeFile(f.path, corrupted);
  await assert.rejects(prepareDesktopBuyer(options, '20000'));
  assert.equal(await readFile(f.path, 'utf8'), corrupted);
});

void test('Payments turns shared paid Auto on and off with exact prices and preserves the channel policy', async (t) => {
  const f = await home();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const options = {
    environment: f.environment,
    prepareRole: async () => role(),
  };
  await prepareDesktopBuyer(options);
  const before = await read(f.path);
  const rates = { inputAtomicPerMtok: '52000', outputAtomicPerMtok: '208000' };
  await assert.rejects(
    prepareDesktopBuyer(
      options,
      String(BigInt(String(table(before.session).depositAtomic)) + 1n),
      rates,
    ),
    /deposit/i,
  );
  assert.deepEqual(await read(f.path), before);
  await prepareDesktopBuyer(options, '10000', rates);
  const enabled = await read(f.path);
  assert.equal(table(enabled.discovery).paidAuto, true);
  assert.deepEqual(table(enabled.request).priceCeilings, rates);
  assert.deepEqual(enabled.session, before.session);
  await prepareDesktopBuyer(options, '10000', null);
  const disabled = await read(f.path);
  assert.equal(table(disabled.discovery).paidAuto, undefined);
  assert.deepEqual(disabled.request, enabled.request);
});

async function legacyHome() {
  const f = await home();
  await mkdir(rolePathIn(f.environment, P2P_ROLES.BUYER, ''), {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  return f;
}

void test('desktop repairs an undersized deposit on a not-yet-migrated legacy profile', async (t) => {
  const f = await legacyHome();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const plan = buildBuyerInit({ ...answers(), maxUsdc: '0.01' });
  const paths = buyerConfigPaths(f.environment);
  await writeFile(
    paths.legacy,
    JSON.stringify({
      ...plan,
      session: { ...plan.session, depositAtomic: '1' },
    }),
    { mode: FILE_MODES.privateFile },
  );
  const options = {
    environment: f.environment,
    prepareRole: async () => role(),
  };
  await prepareDesktopBuyer(options, '20000');
  const text = await readFile(paths.config, 'utf8');
  assert.match(text, /deposit_usdc = "1"/);
  assert.match(text, /max_usdc = "0.02"/);
  assert.equal(await readFile(paths.migrated, 'utf8').then(() => true), true);
});

void test('desktop adds the default channel policy to a legacy profile without one', async (t) => {
  const f = await legacyHome();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const plan = buildBuyerInit(answers());
  const { session: _session, ...legacy } = plan;
  const paths = buyerConfigPaths(f.environment);
  await writeFile(paths.legacy, JSON.stringify(legacy), {
    mode: FILE_MODES.privateFile,
  });
  const options = {
    environment: f.environment,
    prepareRole: async () => role(),
  };
  await prepareDesktopBuyer(options, '10000');
  const updated = await read(f.path);
  assert.deepEqual(table(updated.session), {
    ...BUYER_SESSION_DEFAULT_POLICY,
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  });
  assert.deepEqual(table(updated.request).maxAtomic, '10000');
});

void test('an aborted desktop confirmation never persists the repaired legacy policy', async (t) => {
  const f = await legacyHome();
  t.after(() => rm(f.directory, { recursive: true, force: true }));
  const { session: _session, ...legacy } = buildBuyerInit({
    ...answers(),
    maxUsdc: '0.01',
  });
  const paths = buyerConfigPaths(f.environment);
  await writeFile(paths.legacy, JSON.stringify(legacy), {
    mode: FILE_MODES.privateFile,
  });
  const controller = new AbortController();
  const abort = setTimeout(() => controller.abort(), 0);
  t.after(() => clearTimeout(abort));
  await assert.rejects(
    prepareDesktopBuyer(
      {
        environment: f.environment,
        prepareRole: async () => role(),
        signal: controller.signal,
      },
      '20000',
    ),
    { name: 'AbortError' },
  );
  const text = await readFile(paths.config, 'utf8');
  assert.ok(
    !text.includes('[channels]'),
    'the aborted confirmation adds no channel policy',
  );
  await assert.rejects(loadBuyerSelectionConfig(f.environment), {
    name: 'BuyerSelectionError',
    code: BUYER_SELECTION_CODES.SESSION_REQUIRED,
  });
});
