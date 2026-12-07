import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmod,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
  readBuyerConfigDocument,
  verifyMigratedBuyerConfig,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { setPromoCode } from '@gyblos/buyer/promo-settings';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES, ROLE_FILES } from '@gyblos/config';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit } from '@gyblos/node/buyer-init';
import {
  BUYER_SELECTION_FILE,
  CHANNEL_WHEN_EXHAUSTED,
} from '@gyblos/node/buyer-init-constants';

import {
  legacyDocument,
  legacyHome,
  promoCode,
  signedWithdrawal,
} from './support/buyer-config-fixtures';
import { answers, owner } from './support/buyer-init';

const CONFIG_ROOT = new URL('..', import.meta.url);

void test('a signed seller withdrawal survives migration and every later start', async (t) => {
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const base = buildBuyerInit(answers());
  const doc = {
    ...legacyDocument(base, base.session, await promoCode()),
    sellers: [{ ...base.sellers[0]!, withdrawal: signedWithdrawal() }],
  };
  parseBuyerSelectionConfig(doc);
  const paths = buyerConfigPaths(fixture.environment);
  await writeFile(paths.legacy, JSON.stringify(doc), {
    mode: FILE_MODES.privateFile,
  });
  const migrated = await loadBuyerSelectionConfig(fixture.environment);
  assert.deepEqual(migrated, parseBuyerSelectionConfig(doc));
  assert.deepEqual(
    await loadBuyerSelectionConfig(fixture.environment),
    migrated,
  );
  assert.deepEqual(
    await loadBuyerSelectionConfig(fixture.environment),
    migrated,
  );
  assert.deepEqual(
    parseBuyerConfigToml(await readFile(paths.config, 'utf8')),
    doc,
    'the TOML keeps the withdrawal integers as JSON numbers',
  );
});

void test('the migration check rejects a rewritten document that lost a value', async () => {
  const base = buildBuyerInit(answers());
  const doc = legacyDocument(
    base,
    { ...base.session, renewalBudgetAtomic: '5000000' },
    await promoCode(),
  );
  const text = serializeBuyerConfigDocument(doc);
  const expected = parseBuyerSelectionConfig(doc);
  assert.deepEqual(
    verifyMigratedBuyerConfig(text, expected),
    parseBuyerConfigToml(text),
  );
  const lost = text.replace(/^lifetime_ms.*\n/m, '');
  assert.notEqual(lost, text);
  assert.throws(() => verifyMigratedBuyerConfig(lost, expected), {
    name: 'BuyerSelectionError',
    code: BUYER_SELECTION_CODES.INVALID,
  });
  assert.throws(() => verifyMigratedBuyerConfig('version = [', expected), {
    name: 'BuyerSelectionError',
    code: BUYER_SELECTION_CODES.INVALID,
  });
});

void test('a legacy selection.json keeps the permissions it was read with', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX file modes');
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const base = buildBuyerInit(answers());
  const doc = legacyDocument(base, base.session, await promoCode());
  const paths = buyerConfigPaths(fixture.environment);
  await writeFile(paths.legacy, JSON.stringify(doc), { mode: 0o644 });
  await chmod(paths.legacy, 0o644);
  assert.deepEqual(
    await loadBuyerSelectionConfig(fixture.environment),
    parseBuyerSelectionConfig(doc),
  );
  assert.equal(
    (await stat(paths.config)).mode & FILE_MODES.permissionMask,
    FILE_MODES.privateFile,
  );
  assert.equal(
    (await stat(paths.migrated)).mode & FILE_MODES.permissionMask,
    0o644,
  );
});

void test('legacy channel settings without a mode migrate to their effective exhausted-channel policy', async (t) => {
  const base = buildBuyerInit(answers());
  const terms = {
    depositAtomic: base.session.depositAtomic,
    lifetimeMs: base.session.lifetimeMs,
  };
  const channelId = '11111111111111111111111111111111';
  for (const [legacy, effective] of [
    [
      terms,
      {
        ...terms,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
        renewalBudgetAtomic: BUYER_SESSION_DEFAULT_POLICY.renewalBudgetAtomic,
      },
    ],
    [
      { ...terms, renewalBudgetAtomic: '3000000' },
      {
        ...terms,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
        renewalBudgetAtomic: '3000000',
      },
    ],
    [
      { ...terms, fundedChannelId: channelId },
      {
        ...terms,
        whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
        fundedChannelId: channelId,
      },
    ],
  ] as const)
    for (const repair of [false, true]) {
      const fixture = await legacyHome();
      t.after(() => rm(fixture.directory, { recursive: true, force: true }));
      const doc = legacyDocument(base, legacy, await promoCode());
      const paths = buyerConfigPaths(fixture.environment);
      await writeFile(paths.legacy, JSON.stringify(doc), {
        mode: FILE_MODES.privateFile,
      });
      const read = repair
        ? (await readBuyerConfigDocument(fixture.environment, {
            repairLegacy: (value) => value,
          }))!.value
        : await loadBuyerSelectionConfig(fixture.environment);
      assert.deepEqual(
        parseBuyerSelectionConfig(read).session,
        parseBuyerSelectionConfig({ ...doc, session: effective }).session,
      );
    }
});

void test('an existing config.toml wins over a leftover legacy file and is never replaced', async (t) => {
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const base = buildBuyerInit(answers());
  const legacy = legacyDocument(base, base.session, await promoCode());
  const paths = buyerConfigPaths(fixture.environment);
  const legacyText = JSON.stringify(legacy);
  await writeFile(paths.legacy, legacyText, { mode: FILE_MODES.privateFile });
  const code = await promoCode();
  const current = serializeBuyerConfigDocument({
    ...legacy,
    promoCode: code,
  });
  await writeFile(paths.config, current, { mode: FILE_MODES.privateFile });
  assert.equal(
    (await loadBuyerSelectionConfig(fixture.environment))?.promoCode,
    code,
  );
  assert.equal(await readFile(paths.config, 'utf8'), current);
  assert.equal(await readFile(paths.legacy, 'utf8'), legacyText);
});

void test('two concurrent migrations agree and rename the legacy file once', async (t) => {
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const base = buildBuyerInit(answers());
  const doc = legacyDocument(base, base.session, await promoCode());
  const paths = buyerConfigPaths(fixture.environment);
  const legacyText = JSON.stringify(doc);
  await writeFile(paths.legacy, legacyText, { mode: FILE_MODES.privateFile });
  const expected = parseBuyerSelectionConfig(doc);
  const both = await Promise.all([
    loadBuyerSelectionConfig(fixture.environment),
    loadBuyerSelectionConfig(fixture.environment),
  ]);
  assert.deepEqual(both, [expected, expected]);
  assert.deepEqual(await readdir(join(paths.config, '..')), [
    ROLE_FILES.buyerConfig,
    ROLE_FILES.buyerSelectionMigrated,
  ]);
  assert.equal(await readFile(paths.migrated, 'utf8'), legacyText);
});

void test('a locked writer migrates the home it reads and keeps its change', async (t) => {
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const base = buildBuyerInit(answers());
  const doc = legacyDocument(base, base.session, await promoCode());
  const paths = buyerConfigPaths(fixture.environment);
  await writeFile(paths.legacy, JSON.stringify(doc), {
    mode: FILE_MODES.privateFile,
  });
  const code = await promoCode();
  await setPromoCode(fixture.environment, code);
  const text = await readFile(paths.config, 'utf8');
  assert.ok(text.includes(`promo_code = "${code}"`));
  assert.deepEqual(await readdir(join(paths.config, '..')), [
    ROLE_FILES.buyerConfig,
    ROLE_FILES.buyerSelectionMigrated,
  ]);
  assert.equal(
    (await loadBuyerSelectionConfig(fixture.environment))?.promoCode,
    code,
  );
});

void test('when_exhausted names only the modes this release stores', async () => {
  const base = buildBuyerInit(answers());
  const text = serializeBuyerConfigDocument(base);
  assert.match(text, /when_exhausted = "continue"/);
  const bare = text
    .replace(/^when_exhausted.*\n/m, '')
    .replace(/^continue_budget_usdc.*\n/m, '');
  const withMode = (line: string) =>
    bare.replace('lifetime_ms', `${line}\nlifetime_ms`);
  for (const mode of ['next', 'maybe'])
    assert.throws(
      () => parseBuyerConfigToml(withMode(`when_exhausted = "${mode}"`)),
      {
        name: 'BuyerConfigTomlError',
      },
    );
  assert.throws(
    () => parseBuyerConfigToml(withMode('continue_budget_usdc = "5"')),
    { name: 'BuyerConfigTomlError' },
  );
  assert.throws(
    () => parseBuyerConfigToml(withMode('when_exhausted = "continue"')),
    { name: 'BuyerConfigTomlError' },
  );
  assert.throws(
    () => parseBuyerConfigToml(withMode('when_exhausted = "stop"')),
    { name: 'BuyerConfigTomlError' },
  );
  assert.doesNotThrow(() =>
    parseBuyerConfigToml(withMode('when_exhausted = "ask"')),
  );
  assert.doesNotThrow(() =>
    parseBuyerConfigToml(
      withMode('when_exhausted = "continue"\ncontinue_budget_usdc = "5"'),
    ),
  );
  assert.doesNotThrow(() =>
    parseBuyerConfigToml(
      withMode(`when_exhausted = "stop"\nchannel_id = "${owner}"`),
    ),
  );
});

void test('the boundary round-trips discovery, seller extras, reasoning and aliases', async () => {
  const base = buildBuyerInit(answers());
  const doc = {
    ...legacyDocument(base, base.session, await promoCode()),
    request: { ...base.request, reasoning: 'low', lowestReasoning: 'off' },
    sellers: [
      {
        ...base.sellers[0]!,
        manualTrust: true,
        withdrawal: signedWithdrawal(),
      },
    ],
    discovery: { baseUrl: 'https://discovery.example/v2', maxPages: 3 },
    models: [
      {
        id: base.request.selection.modelId,
        aliases: ['small', 'fast'],
        selection: base.request.selection,
        maxTokens: 256,
      },
    ],
  };
  parseBuyerSelectionConfig(doc);
  const text = serializeBuyerConfigDocument(doc);
  for (const line of [
    'manual_trust = true',
    'lowest_reasoning = "off"',
    'aliases = [',
    'base_url = "https://discovery.example/v2"',
  ])
    assert.ok(text.includes(line), line);
  assert.deepEqual(parseBuyerConfigToml(text), doc);
  const open = {
    ...base,
    pinnedNodeId: undefined,
    sellers: [],
    discovery: { open: true, paidAuto: true },
  };
  parseBuyerSelectionConfig(open);
  const openText = serializeBuyerConfigDocument(open);
  assert.ok(openText.includes('open = true'));
  assert.ok(openText.includes('paid_auto = true'));
  const { pinnedNodeId: _pinned, ...openDocument } = open;
  assert.deepEqual(parseBuyerConfigToml(openText), openDocument);
});

void test('a maximal buyer config stays under the selection file limit', async () => {
  const base = buildBuyerInit(answers());
  const long = (prefix: string) => prefix.padEnd(64, 'x');
  const sellers = Array.from({ length: 16 }, (_unused, index) => ({
    ...base.sellers[0]!,
    nodeId: index.toString(16).padStart(2, '0').repeat(32),
    relayUrl: `https://relay-${index}.example/${long('r')}`,
    withdrawal: signedWithdrawal(),
  }));
  const models = Array.from({ length: 32 }, (_unused, index) => ({
    id: `model-${index}`,
    aliases: Array.from({ length: 8 }, (_none, alias) =>
      long(`alias-${index}-${alias}-`),
    ),
    selection: base.request.selection,
    maxTokens: base.request.maxTokens,
  }));
  const doc = {
    ...legacyDocument(base, base.session, await promoCode()),
    sellers,
    models,
  };
  const text = serializeBuyerConfigDocument(doc);
  assert.ok(
    Buffer.byteLength(text) < BUYER_SELECTION_FILE.maxBytes,
    `${Buffer.byteLength(text)} bytes`,
  );
});

void test('the documented buyer config.toml example is a valid document', async () => {
  const guide = await readFile(
    new URL('docs/running-a-node.md', CONFIG_ROOT),
    'utf8',
  );
  const block = /```toml\n(version = 1\n[\s\S]*?)```/.exec(guide)?.[1];
  assert.ok(block, 'the guide has a complete buyer config.toml example');
  const document = parseBuyerConfigToml(block);
  assert.equal(document.request === undefined, false);
  assert.ok(Array.isArray(document.sellers));
  parseBuyerSelectionConfig(document);
});

void test('a config.toml saved by a locked writer during migration wins', async (t) => {
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const base = buildBuyerInit(answers());
  const doc = legacyDocument(base, base.session, await promoCode());
  const paths = buyerConfigPaths(fixture.environment);
  await writeFile(paths.legacy, JSON.stringify(doc), {
    mode: FILE_MODES.privateFile,
  });
  const code = await promoCode();
  const document = await readBuyerConfigDocument(fixture.environment, {
    repairLegacy: (value) => {
      const saved = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', 'code', code],
        {
          env: { ...process.env, ...fixture.environment },
          encoding: 'utf8',
        },
      );
      assert.equal(saved.status, 0, saved.stderr);
      return value;
    },
  });
  assert.equal(
    parseBuyerSelectionConfig(document?.value).promoCode,
    code,
    'the newer saved value wins over the legacy copy',
  );
  const text = await readFile(paths.config, 'utf8');
  assert.ok(text.includes(`promo_code = "${code}"`));
  assert.deepEqual(await readdir(join(paths.config, '..')), [
    ROLE_FILES.buyerConfig,
    ROLE_FILES.buyerSelectionMigrated,
  ]);
});
