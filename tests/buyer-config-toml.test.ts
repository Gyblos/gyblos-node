import assert from 'node:assert/strict';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createSignableMessage, generateKeyPairSigner } from '@solana/kit';

import {
  buyerConfigPaths,
  loadBuyerSelectionConfig,
  parseBuyerConfigTomlDocument,
  serializeBuyerConfig,
} from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { setPromoCode } from '@gyblos/buyer/promo-settings';
import {
  BuyerSelectionError,
  parseBuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import { FILE_MODES, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { P2P_ROLES, PROMO_CODE } from '@gyblos/protocol/constants';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import type { Signer } from '@gyblos/protocol/signing';

import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';

async function promoCode() {
  const key = await generateKeyPairSigner();
  const signer: Signer = async (bytes) => {
    const signatures = await key.signMessages([createSignableMessage(bytes)]);
    return signatures[0]![key.address]!;
  };
  return signPromoCode(
    {
      version: PROMO_CODE.version,
      owner: key.address,
      nonce: 'ef'.repeat(PROMO_CODE.nonceBytes),
      expiresAt: 1_900_000_000_000,
      discountBps: 10000,
    },
    signer,
  );
}

async function legacyHome() {
  const fixture = await home();
  await mkdir(rolePathIn(fixture.environment, P2P_ROLES.BUYER, ''), {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  return fixture;
}

function legacyDocument(base: unknown, session: unknown, code: string) {
  const plan = base as ReturnType<typeof buildBuyerInit>;
  return {
    ...plan,
    pinnedNodeId: sellerNodeId,
    promoCode: code,
    failover: 'safe',
    quoteWindowMs: 500,
    routing: {
      onBusy: 'reroute',
      allowPinnedFallback: true,
      allowHigherPriceFallback: true,
      queueWaitMs: 1000,
    },
    models: [
      {
        id: plan.request.selection.modelId,
        selection: plan.request.selection,
        maxTokens: 64,
      },
    ],
    identity: { rpcUrl: plan.identity.rpcUrl, reuseMs: 0 },
    session,
  };
}

void test('fresh init writes a private TOML config.toml and no selection.json', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const result = await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  assert.equal(result.path, fixture.path);
  assert.equal(
    fixture.path,
    rolePathIn(fixture.environment, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig),
  );
  const text = await readFile(fixture.path, 'utf8');
  assert.match(text, /^version = 1\n/);
  assert.match(text, /\[channels\]/);
  assert.match(text, /deposit_usdc = "1"/);
  assert.deepEqual(await readdir(join(fixture.path, '..')), [
    ROLE_FILES.buyerConfig,
  ]);
  assert.equal(
    (await stat(fixture.path)).mode & FILE_MODES.permissionMask,
    FILE_MODES.privateFile,
  );
  const plan = buildBuyerInit(answers());
  assert.deepEqual(parseBuyerConfigTomlDocument(text), plan);
  assert.deepEqual(
    await loadBuyerSelectionConfig(fixture.environment),
    parseBuyerSelectionConfig(plan),
  );
});

void test('the serialize and parse boundary round-trips every stored field', async (t) => {
  const code = await promoCode();
  const base = buildBuyerInit(answers());
  const doc = legacyDocument(
    base,
    {
      ...base.session,
      withdrawDelaySeconds: 900,
      automaticChannels: true,
      renewalBudgetAtomic: '5000000',
    },
    code,
  );
  parseBuyerSelectionConfig(doc);
  const text = serializeBuyerConfig(doc);
  assert.match(text, /when_exhausted = "continue"/);
  assert.match(text, /continue_budget_usdc = "5"/);
  assert.match(text, /promo_code = "/);
  assert.deepEqual(parseBuyerConfigTomlDocument(text), doc);
});

void test('one-time migration converts every legacy field, renames the old file and never runs twice', async (t) => {
  const code = await promoCode();
  const base = buildBuyerInit(answers());
  const variants: [string, unknown, string[]][] = [
    [
      'continue',
      {
        ...base.session,
        withdrawDelaySeconds: 900,
        automaticChannels: true,
        renewalBudgetAtomic: '5000000',
      },
      ['when_exhausted = "continue"', 'continue_budget_usdc = "5"'],
    ],
    [
      'stop',
      { ...base.session, fundedChannelId: owner },
      ['when_exhausted = "stop"', `channel_id = "${owner}"`],
    ],
    [
      'next',
      {
        ...base.session,
        totalDepositAtomic: '9000000',
        withdrawDelaySeconds: 1800,
        automaticChannels: false,
      },
      [
        'when_exhausted = "next"',
        'total_deposit_usdc = "9"',
        'withdraw_delay_seconds = 1800',
        'automatic = false',
      ],
    ],
  ];
  for (const [label, session, expected] of variants) {
    const fixture = await legacyHome();
    t.after(() => rm(fixture.directory, { recursive: true, force: true }));
    const doc = legacyDocument(base, session, code);
    parseBuyerSelectionConfig(doc);
    const paths = buyerConfigPaths(fixture.environment);
    const legacyText = JSON.stringify(doc);
    await writeFile(paths.legacy, legacyText, { mode: FILE_MODES.privateFile });
    const migrated = await loadBuyerSelectionConfig(fixture.environment);
    assert.deepEqual(migrated, parseBuyerSelectionConfig(doc), label);
    const text = await readFile(paths.config, 'utf8');
    for (const line of expected)
      assert.ok(text.includes(line), `${label}: ${line}`);
    assert.deepEqual(parseBuyerConfigTomlDocument(text), doc, label);
    assert.deepEqual(await readdir(join(paths.config, '..')), [
      ROLE_FILES.buyerConfig,
      ROLE_FILES.buyerSelectionMigrated,
    ]);
    assert.equal(await readFile(paths.migrated, 'utf8'), legacyText, label);
    assert.deepEqual(
      await loadBuyerSelectionConfig(fixture.environment),
      parseBuyerSelectionConfig(doc),
      label,
    );
    assert.equal(await readFile(paths.config, 'utf8'), text, label);
  }
});

void test('a malformed legacy selection.json is reported and never overwritten', async (t) => {
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const paths = buyerConfigPaths(fixture.environment);
  await writeFile(paths.legacy, '{ not json', { mode: FILE_MODES.privateFile });
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    name: 'BuyerSelectionError',
    code: BUYER_SELECTION_CODES.INVALID,
  });
  await assert.rejects(stat(paths.config), { code: 'ENOENT' });
  assert.equal(await readFile(paths.legacy, 'utf8'), '{ not json');
  assert.deepEqual(await readdir(join(paths.legacy, '..')), [
    ROLE_FILES.buyerSelectionLegacy,
  ]);
});

void test('a malformed or out-of-range config.toml fails without rewriting it', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const paths = buyerConfigPaths(fixture.environment);
  const broken = 'version = [not toml';
  await writeFile(paths.config, broken, { mode: FILE_MODES.privateFile });
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    name: 'BuyerSelectionError',
    code: BUYER_SELECTION_CODES.INVALID,
  });
  assert.equal(await readFile(paths.config, 'utf8'), broken);

  const base = buildBuyerInit(answers());
  const valid = serializeBuyerConfig(base);
  const tooSmall = valid.replace(
    'deposit_usdc = "1"',
    'deposit_usdc = "0.001"',
  );
  assert.notEqual(tooSmall, valid);
  await writeFile(paths.config, tooSmall, { mode: FILE_MODES.privateFile });
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    name: 'BuyerSelectionError',
    code: BUYER_SELECTION_CODES.DEPOSIT_MINIMUM,
  });
  const unknownMode = valid.replace(
    'when_exhausted = "next"',
    'when_exhausted = "maybe"',
  );
  assert.notEqual(unknownMode, valid);
  await writeFile(paths.config, unknownMode, { mode: FILE_MODES.privateFile });
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    name: 'BuyerSelectionError',
    code: BUYER_SELECTION_CODES.INVALID,
  });
  assert.equal(await readFile(paths.config, 'utf8'), unknownMode);
});

void test('the promo writer stores TOML and the reader returns it', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(answers(), {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const code = await promoCode();
  await setPromoCode(fixture.environment, code);
  const paths = buyerConfigPaths(fixture.environment);
  const text = await readFile(paths.config, 'utf8');
  assert.ok(text.includes(`promo_code = "${code}"`));
  assert.equal(parseBuyerConfigTomlDocument(text).promoCode, code);
  assert.equal(
    (await loadBuyerSelectionConfig(fixture.environment))?.promoCode,
    code,
  );
  await setPromoCode(fixture.environment, null);
  assert.equal(
    parseBuyerConfigTomlDocument(await readFile(paths.config, 'utf8'))
      .promoCode,
    undefined,
  );
});

void test('a home with no buyer settings reads as absent', async (t) => {
  const fixture = await legacyHome();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  assert.equal(await loadBuyerSelectionConfig(fixture.environment), undefined);
  const paths = buyerConfigPaths(fixture.environment);
  assert.deepEqual(await readdir(join(paths.config, '..')), []);
});
