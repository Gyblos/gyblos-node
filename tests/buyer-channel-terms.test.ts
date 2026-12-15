import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  AutoSettingsError,
  setBuyerChannelTerms,
  setBuyerWhenExhausted,
} from '@gyblos/buyer/auto-settings';
import { configuredBuyerAccess } from '@gyblos/buyer/desktop-api';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { writeChannelTermsJson } from '@gyblos/buyer/sidecar-settings';
import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { withBuyerRuntime } from '@gyblos/node/buyer-runtime';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import {
  createBatchBuyer,
  createBatchSeller,
  openBatchBuyerPool,
} from '@gyblos/payments-upto/batch-session';
import {
  BUYER_API,
  BUYER_SIDECAR_EXIT,
  parseBuyerApiPolicy,
} from '@gyblos/protocol/buyer-api';

import { sessionRig } from './support/batch-session';
import { readBuyerConfig, writeBuyerConfig } from './support/buyer-config';
import { answers, home, role, sellerNodeId } from './support/buyer-init';

async function initialized(maxUsdc = '0.01') {
  const fixture = await home();
  await initializeBuyer(
    { ...answers(), maxUsdc },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const read = () =>
    readBuyerConfig<ReturnType<typeof buildBuyerInit>>(fixture.path);
  return { ...fixture, read };
}

void test('desktop channel terms write automatic opening and the deposit per channel while the buyer is stopped', async (t) => {
  const fixture = await initialized();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const before = await fixture.read();
  await setBuyerChannelTerms(fixture.environment, {
    automatic: false,
    depositAtomic: '250000',
  });
  assert.deepEqual(await fixture.read(), {
    ...before,
    session: {
      ...before.session,
      automaticChannels: false,
      depositAtomic: '250000',
    },
  });
  const buyer = await withBuyerRuntime(fixture.environment, async () => ({
    close: async () => {},
  }));
  try {
    await assert.rejects(
      setBuyerChannelTerms(fixture.environment, {
        automatic: true,
        depositAtomic: '1000000',
      }),
      { code: NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE },
    );
  } finally {
    await buyer.close();
  }
  await setBuyerChannelTerms(fixture.environment, {
    automatic: true,
    depositAtomic: '1000000',
  });
  const restored = parseBuyerSelectionConfig(await fixture.read());
  assert.equal(restored.session?.automaticChannels, true);
  assert.equal(restored.session?.depositAtomic, '1000000');
});

void test('desktop channel terms refuse a deposit outside 0.01 to 1 USDC or above the continue limit', async (t) => {
  const fixture = await initialized();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const before = await fixture.read();
  const below = String(BigInt(BATCH_SESSION_DEFAULTS.minDepositAtomic) - 1n);
  const above = String(BigInt(BATCH_SESSION_DEFAULTS.maxDepositAtomic) + 1n);
  for (const depositAtomic of [below, above, '0'])
    await assert.rejects(
      setBuyerChannelTerms(fixture.environment, {
        automatic: true,
        depositAtomic,
      }),
      AutoSettingsError,
    );
  assert.deepEqual(await fixture.read(), before);
  await setBuyerChannelTerms(fixture.environment, {
    automatic: true,
    depositAtomic: '100000',
  });
  await setBuyerWhenExhausted(fixture.environment, {
    mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    budgetAtomic: '200000',
  });
  const budgeted = await fixture.read();
  await assert.rejects(
    setBuyerChannelTerms(fixture.environment, {
      automatic: true,
      depositAtomic: '300000',
    }),
    AutoSettingsError,
  );
  assert.deepEqual(await fixture.read(), budgeted);
});

void test('the local buyer policy reports automatic opening only when it is off', () => {
  const policy = {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'qwen3-0.6b',
    maxTokens: 128,
    maxAtomic: '0',
    network: DEVNET,
    mint: DEVNET_USDC,
    payer: '11111111111111111111111111111111',
    depositAtomic: '1000000',
    lifetimeMs: 3600000,
  };
  assert.equal(
    parseBuyerApiPolicy({ ...policy, automaticChannels: false })
      .automaticChannels,
    false,
  );
  assert.equal(parseBuyerApiPolicy(policy).automaticChannels, undefined);
  for (const automaticChannels of [true, 'false', 0])
    assert.throws(() => parseBuyerApiPolicy({ ...policy, automaticChannels }));
  const config = parseBuyerSelectionConfig(buildBuyerInit(answers()));
  const session = config.session!;
  const access = (automaticChannels: boolean) =>
    configuredBuyerAccess(
      config.request,
      role(),
      'synthetic-token',
      { ...session, automaticChannels },
      config,
    ).desktopPolicy;
  assert.equal(access(false)?.automaticChannels, false);
  assert.equal(access(true)?.automaticChannels, undefined);
});

void test('desktop channel terms refuse a deposit below the maximum per response', async (t) => {
  const fixture = await initialized('0.5');
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const before = await fixture.read();
  await assert.rejects(
    setBuyerChannelTerms(fixture.environment, {
      automatic: true,
      depositAtomic: '250000',
    }),
    /maximum per response exceeds the channel deposit/,
  );
  assert.deepEqual(await fixture.read(), before);
});

void test('desktop channel terms refuse lowering the deposit below an open channel', async (t) => {
  const rig = await sessionRig({ sellerNodeId, depositAtomic: '1000000' });
  t.after(rig.dispose);
  const environment = { GYBLOS_HOME: rig.root };
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment, prepareRole: async () => role() },
  );
  await rig.open();
  await assert.rejects(
    setBuyerChannelTerms(environment, {
      automatic: true,
      depositAtomic: BATCH_SESSION_DEFAULTS.minDepositAtomic,
    }),
    /open channel/,
  );
  await setBuyerChannelTerms(environment, {
    automatic: false,
    depositAtomic: '1000000',
  });
});

void test('desktop channel terms refuse lowering the deposit below an open pooled channel', async (t) => {
  const rig = await sessionRig({ sellerNodeId, depositAtomic: '1000000' });
  t.after(rig.dispose);
  const environment = { GYBLOS_HOME: rig.root };
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment, prepareRole: async () => role() },
  );
  const second = { ...rig.terms, sellerNodeId: '56'.repeat(32) };
  const paths = batchPoolPathsIn(environment);
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: '2000000',
    now: rig.now,
    backend: async () => assert.fail('unexpected deposit'),
  });
  await pool.allocate(second);
  await pool.dispose();
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    terms: second,
    paths: batchPoolChannelPaths(paths, second.sellerNodeId),
  });
  await createBatchSeller({
    ...rig.sellerOptions,
    terms: second,
    paths: batchSessionPathsIn(
      { GYBLOS_HOME: join(rig.root, 'second') },
      'seller',
    ),
  }).then(async (seller) => seller.open(await buyer.open()));
  await buyer.dispose();
  await assert.rejects(
    setBuyerChannelTerms(environment, {
      automatic: true,
      depositAtomic: BATCH_SESSION_DEFAULTS.minDepositAtomic,
    }),
    /open channel/,
  );
});

void test('desktop channel terms turn automatic opening off without changing a deposit below the maximum per response', async (t) => {
  const fixture = await initialized('0.5');
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const before = await fixture.read();
  await writeBuyerConfig(fixture.path, {
    ...before,
    session: { ...before.session, depositAtomic: '250000' },
  });
  await setBuyerChannelTerms(fixture.environment, {
    automatic: false,
    depositAtomic: '250000',
  });
  const saved = parseBuyerSelectionConfig(await fixture.read());
  assert.equal(saved.session?.automaticChannels, false);
  assert.equal(saved.session?.depositAtomic, '250000');
});

void test('desktop channel terms allow lowering the deposit once the open channel expired', async (t) => {
  const rig = await sessionRig({ sellerNodeId, depositAtomic: '1000000' });
  t.after(rig.dispose);
  const environment = { GYBLOS_HOME: rig.root };
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment, prepareRole: async () => role() },
  );
  await rig.open();
  t.mock.method(Date, 'now', () => rig.terms.expiresAt + 1);
  await setBuyerChannelTerms(environment, {
    automatic: true,
    depositAtomic: BATCH_SESSION_DEFAULTS.minDepositAtomic,
  });
});

void test('desktop channel terms refuse lowering the deposit while a pooled channel is still opening', async (t) => {
  const rig = await sessionRig({ sellerNodeId, depositAtomic: '1000000' });
  t.after(rig.dispose);
  const environment = { GYBLOS_HOME: rig.root };
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment, prepareRole: async () => role() },
  );
  const second = { ...rig.terms, sellerNodeId: '56'.repeat(32) };
  const paths = batchPoolPathsIn(environment);
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: '2000000',
    now: rig.now,
    backend: async () => assert.fail('unexpected deposit'),
  });
  await pool.allocate(second);
  await pool.dispose();
  const buyer = await createBatchBuyer({
    ...rig.buyerOptions,
    terms: second,
    paths: batchPoolChannelPaths(paths, second.sellerNodeId),
  });
  await buyer.open();
  await buyer.dispose();
  await assert.rejects(
    setBuyerChannelTerms(environment, {
      automatic: true,
      depositAtomic: BATCH_SESSION_DEFAULTS.minDepositAtomic,
    }),
    /open channel/,
  );
});

void test('desktop channel terms refuse lowering the deposit when the channel journal cannot be read', async (t) => {
  const rig = await sessionRig({ sellerNodeId, depositAtomic: '1000000' });
  t.after(rig.dispose);
  const environment = { GYBLOS_HOME: rig.root };
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment, prepareRole: async () => role() },
  );
  await rig.open();
  await writeFile(batchPoolPathsIn(environment).state, '{', { mode: 0o600 });
  await assert.rejects(
    setBuyerChannelTerms(environment, {
      automatic: true,
      depositAtomic: BATCH_SESSION_DEFAULTS.minDepositAtomic,
    }),
    AutoSettingsError,
  );
});

void test('the channel terms sidecar reports an open-channel refusal with its own exit code', async (t) => {
  const rig = await sessionRig({ sellerNodeId, depositAtomic: '1000000' });
  t.after(rig.dispose);
  const environment = { GYBLOS_HOME: rig.root };
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment, prepareRole: async () => role() },
  );
  await rig.open();
  const lower = JSON.stringify({
    automatic: true,
    depositAtomic: BATCH_SESSION_DEFAULTS.minDepositAtomic,
  });
  assert.equal(
    await writeChannelTermsJson(environment, lower),
    BUYER_SIDECAR_EXIT.OPEN_CHANNEL_DEPOSIT,
  );
  assert.equal(
    await writeChannelTermsJson(
      environment,
      JSON.stringify({ automatic: true, depositAtomic: '1000000', extra: 1 }),
    ),
    1,
  );
  assert.equal(await writeChannelTermsJson(environment, '{'), 1);
  assert.equal(
    await writeChannelTermsJson(
      environment,
      JSON.stringify({ automatic: false, depositAtomic: '1000000' }),
    ),
    0,
  );
});
