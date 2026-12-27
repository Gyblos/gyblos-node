import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  channelSettingsJson,
  writeMaxChannelsJson,
  writeWhenExhaustedJson,
} from '@gyblos/buyer/sidecar-settings';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { parseBuyerSessionPolicy } from '@gyblos/node/session-policy';
import {
  createBatchBuyer,
  inspectBatchSession,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';
import { readBuyerConfig } from './support/buyer-config';
import { answers, home, role } from './support/buyer-init';
import { multisellerLoopback } from './support/multiseller-session';

void test('an omitted when_exhausted means continue with the default no-cap authority without rewriting the file', async () => {
  const base = buildBuyerInit(answers());
  const text = serializeBuyerConfigDocument(base)
    .replace(/^when_exhausted = .*\n/m, '')
    .replace(/^continue_budget_usdc = .*\n/m, '');
  assert.equal(text.includes('when_exhausted'), false);
  const parsed = parseBuyerConfigToml(text);
  assert.deepEqual(parsed.session, {
    ...base.session,
    whenExhausted: 'continue',
    renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
  });
  assert.equal(text.includes('continue_budget_usdc'), false);
});

void test('when_exhausted ask round-trips as exactly one stored mode and no budget or channel', () => {
  const base = buildBuyerInit(answers());
  const document = {
    ...base,
    session: {
      depositAtomic: '1000000',
      lifetimeMs: 3600000,
      whenExhausted: 'ask',
    },
  };
  const text = serializeBuyerConfigDocument(document);
  assert.match(text, /when_exhausted = "ask"/);
  assert.doesNotMatch(text, /continue_budget_usdc|channel_id/);
  assert.deepEqual(parseBuyerConfigToml(text).session, document.session);
  assert.equal(parseBuyerSessionPolicy(document.session).whenExhausted, 'ask');
});

void test('an unknown when_exhausted mode is invalid rather than ignored', () => {
  assert.throws(
    () =>
      parseBuyerSessionPolicy({
        depositAtomic: '10000',
        lifetimeMs: 3600000,
        whenExhausted: 'sometimes',
      }),
    { code: SESSION_CODES.INVALID },
  );
});

void test('ask mode requires one explicit replacement authorization and reports the full replacement deposit', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  for (let index = 1; index <= 25; index++) await rig.serve(index, '200');
  const route = {
    payer: rig.terms.buyer,
    network: rig.terms.network,
    mint: rig.terms.mint,
    nodeId: rig.terms.sellerNodeId,
    owner: rig.terms.owner,
    maxAtomic: '5001',
    renewalPolicy: {
      depositAtomic: '10000',
      whenExhausted: 'ask' as const,
    },
  };
  const decide = (replacementConfirmed: boolean) =>
    paidChannelEligibility(
      { GYBLOS_HOME: rig.root },
      { ...route, replacementConfirmed },
      rig.now,
      async () => SESSION_STATES.OPEN,
      new AbortController().signal,
    );
  assert.equal(
    (await decide(false)).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  const confirmed = await decide(true);
  assert.equal(confirmed.blocker, null);
  assert.equal(confirmed.renewalDepositAtomic, '10000');
});

void test('continue mode with the default no-cap authority renews an open channel that cannot cover one response, with its deposit', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  for (let index = 1; index <= 25; index++) await rig.serve(index, '200');
  const route = {
    payer: rig.terms.buyer,
    network: rig.terms.network,
    mint: rig.terms.mint,
    nodeId: rig.terms.sellerNodeId,
    owner: rig.terms.owner,
    maxAtomic: '5001',
    renewalPolicy: {
      depositAtomic: '10000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
    },
  };
  const decided = await paidChannelEligibility(
    { GYBLOS_HOME: rig.root },
    route,
    rig.now,
    async () => SESSION_STATES.OPEN,
    new AbortController().signal,
  );
  assert.equal(decided.blocker, null);
  assert.equal(decided.renewalDepositAtomic, '10000');
});

void test('the continuation limit counts only live deposits and refuses a renewal that does not fit', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  for (let index = 1; index <= 30; index++) await rig.serve(index, '200');
  const decide = (renewalBudgetAtomic: string) =>
    paidChannelEligibility(
      { GYBLOS_HOME: rig.root },
      {
        payer: rig.terms.buyer,
        network: rig.terms.network,
        mint: rig.terms.mint,
        nodeId: rig.terms.sellerNodeId,
        owner: rig.terms.owner,
        maxAtomic: '10000',
        renewalPolicy: { depositAtomic: '10000', renewalBudgetAtomic },
      },
      rig.now,
      async () => SESSION_STATES.OPEN,
      new AbortController().signal,
    );
  const fits = await decide('15000');
  assert.equal(fits.blocker, null);
  assert.equal(fits.renewalDepositAtomic, '10000');
  const result = await decide('9999');
  assert.equal(result.blocker, SESSION_CODES.LIMIT);
  assert.equal(result.renewalDepositAtomic, undefined);
});

void test('the Desktop worker setting boundary rejects malformed mode payloads', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const before = await readBuyerConfig(fixture.path);
  assert.equal(
    await writeWhenExhaustedJson(
      fixture.environment,
      JSON.stringify({ mode: 'ask', budgetAtomic: 'not-atomic' }),
    ),
    false,
  );
  assert.deepEqual(await readBuyerConfig(fixture.path), before);
  assert.equal(
    await writeWhenExhaustedJson(
      fixture.environment,
      JSON.stringify({ mode: 'ask', note: 'untrusted' }),
    ),
    false,
  );
  assert.equal(
    await writeWhenExhaustedJson(
      fixture.environment,
      JSON.stringify({ mode: 'continue', budgetAtomic: '5000000' }),
    ),
    true,
  );
  assert.deepEqual(
    JSON.parse((await channelSettingsJson(fixture.environment))!),
    {
      whenExhausted: 'continue',
      continueBudgetAtomic: '5000000',
      maxChannels: 5,
    },
  );
});

void test('the Desktop worker replaces a saved continue limit with no limit', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  for (const budgetAtomic of ['5000000', NO_SPENDING_CAP_ATOMIC]) {
    assert.equal(
      await writeWhenExhaustedJson(
        fixture.environment,
        JSON.stringify({ mode: 'continue', budgetAtomic }),
      ),
      true,
    );
    assert.deepEqual(
      JSON.parse((await channelSettingsJson(fixture.environment))!),
      {
        whenExhausted: 'continue',
        continueBudgetAtomic: budgetAtomic,
        maxChannels: 5,
      },
    );
  }
});

void test('the Desktop worker saves the most channels open at once only as a whole number from 1 to 16', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const before = await readBuyerConfig(fixture.path);
  for (const bad of ['0', '17', '2.5', 'five', '', '5 ', '-1'])
    assert.equal(
      await writeMaxChannelsJson(fixture.environment, bad),
      false,
      bad,
    );
  assert.equal(
    await writeMaxChannelsJson(fixture.environment, undefined),
    false,
  );
  assert.deepEqual(await readBuyerConfig(fixture.path), before);
  assert.equal(await writeMaxChannelsJson(fixture.environment, '8'), true);
  assert.equal(
    JSON.parse((await channelSettingsJson(fixture.environment))!).maxChannels,
    8,
  );
  assert.match(await readFile(fixture.path, 'utf8'), /max_channels = 8/);
});

void test('the when-exhausted CLI stores ask without pinning an open channel', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const path = rolePathIn(
    fixture.environment,
    P2P_ROLES.BUYER,
    ROLE_FILES.buyerConfig,
  );
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'apps/node/src/bin.ts',
        'buyer',
        'when-exhausted',
        ...args,
      ],
      { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
    );
  assert.equal(run('continue', '3').status, 0);
  const continued = (await readBuyerConfig(path)) as never;
  assert.equal(
    (continued as { session: { renewalBudgetAtomic?: string } }).session
      .renewalBudgetAtomic,
    '3000000',
  );
  assert.equal(run('ask').status, 0);
  const asked = (await readBuyerConfig(path)) as {
    session: Record<string, unknown>;
  };
  assert.equal(asked.session.whenExhausted, 'ask');
  assert.equal(asked.session.renewalBudgetAtomic, undefined);
  assert.equal(asked.session.fundedChannelId, undefined);
});
