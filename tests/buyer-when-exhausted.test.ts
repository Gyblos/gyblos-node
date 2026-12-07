import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import {
  channelSettingsJson,
  writeWhenExhaustedJson,
} from '@gyblos/buyer/sidecar-settings';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import {
  parseBuyerSessionPolicy,
  replacementTerms,
} from '@gyblos/node/session-policy';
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

void test('an omitted when_exhausted means continue with the default 5 USDC authority without rewriting the file', async () => {
  const base = buildBuyerInit(answers());
  const text = serializeBuyerConfigDocument(base)
    .replace(/^when_exhausted = .*\n/m, '')
    .replace(/^continue_budget_usdc = .*\n/m, '');
  assert.equal(text.includes('when_exhausted'), false);
  const parsed = parseBuyerConfigToml(text);
  assert.deepEqual(parsed.session, {
    ...base.session,
    whenExhausted: 'continue',
    renewalBudgetAtomic: '5000000',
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

void test('ask mode prices one confirmed replacement as a fresh per-channel deposit', async () => {
  const policy = parseBuyerSessionPolicy({
    depositAtomic: '10000',
    lifetimeMs: 3600000,
    whenExhausted: 'ask',
  });
  const rig = await sessionRig({ depositAtomic: '10000' });
  try {
    const quote = {
      offer: {
        ...rig.terms,
        nodeId: rig.terms.sellerNodeId,
        maxAtomic: '10000',
      },
    };
    const terms = replacementTerms(
      policy,
      rig.now,
      quote as never,
      '4000',
    )('5000');
    assert.equal(terms.depositAtomic, '10000');
  } finally {
    await rig.dispose();
  }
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
  const decide = (replacementAuthorized: boolean) =>
    paidChannelEligibility(
      { GYBLOS_HOME: rig.root },
      { ...route, replacementAuthorized },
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

void test('reaching the continuation limit is a typed limit refusal before replacement', async (t) => {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  for (let index = 1; index <= 30; index++) await rig.serve(index, '200');
  const result = await paidChannelEligibility(
    { GYBLOS_HOME: rig.root },
    {
      payer: rig.terms.buyer,
      network: rig.terms.network,
      mint: rig.terms.mint,
      nodeId: rig.terms.sellerNodeId,
      owner: rig.terms.owner,
      maxAtomic: '10000',
      renewalPolicy: {
        depositAtomic: '10000',
        renewalBudgetAtomic: '15000',
      },
    },
    rig.now,
    async () => SESSION_STATES.OPEN,
    new AbortController().signal,
  );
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
      channelId: null,
    },
  );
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

void test('with automatic channels off, a continuation replacement needs the same explicit authorization as Ask', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const host = createBuyerSessionManager({
    ...f.options,
    policy: {
      depositAtomic: '10000',
      renewalBudgetAtomic: '20000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      automaticChannels: false,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    replacementAllowed: async () => false,
    inspect: () => inspectBatchSession(f.a.buyerOptions.paths),
    backend: async () => ({
      inspect: () => inspectBatchSession(f.a.buyerOptions.paths),
      create: async () => f.a.buyer,
      observe: f.a.sellerOptions.observe,
      availableBalance: async () => '20000',
      renew: async () => assert.fail('no replacement without authorization'),
    }),
  });
  t.after(host.close);
  const offer = f.offers[0]!;
  const signal = new AbortController().signal;
  await host.execute(await offer.quote(1), offer.input, signal);
  await assert.rejects(
    host.execute(
      await offer.quote(2, { maxAtomic: '10000' }),
      offer.input,
      signal,
    ),
    { code: SESSION_CODES.REPLACEMENT_REQUIRED },
  );
  assert.deepEqual(f.a.calls, ['deposit']);
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  await rig.open();
  for (let index = 1; index <= 25; index++) await rig.serve(index, '200');
  const decide = (replacementAuthorized: boolean) =>
    paidChannelEligibility(
      { GYBLOS_HOME: rig.root },
      {
        payer: rig.terms.buyer,
        network: rig.terms.network,
        mint: rig.terms.mint,
        nodeId: rig.terms.sellerNodeId,
        owner: rig.terms.owner,
        maxAtomic: '5001',
        renewalPolicy: {
          depositAtomic: '10000',
          renewalBudgetAtomic: '20000',
          whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
          automaticChannels: false,
        },
        replacementAuthorized,
      },
      rig.now,
      async () => SESSION_STATES.OPEN,
      new AbortController().signal,
    );
  assert.equal(
    (await decide(false)).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal((await decide(true)).blocker, null);
});

void test('an unfunded staged replacement in Ask mode is not funded by a request without authorization', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  await f.a.open();
  await f.a.serve(1, '40');
  const channelId = f.a.buyer.snapshot().channelId!;
  await f.a.buyer.dispose();
  await renewBatchSession({
    paths: f.a.buyerOptions.paths,
    expectedChannelId: channelId,
    terms: { ...f.a.terms, expiresAt: f.a.terms.expiresAt + 1 },
    now: f.a.now,
    observe: async () => assert.fail('a retired channel is not observed'),
    totalBudgetAtomic: '20000',
    retire: true,
  });
  f.a.time(f.a.now() + 1);
  const calls = [...f.a.calls];
  const inspect = () => inspectBatchSession(f.a.buyerOptions.paths);
  const host = createBuyerSessionManager({
    ...f.options,
    policy: {
      depositAtomic: '10000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    replacementAllowed: async () => false,
    inspect,
    backend: async () => ({
      inspect,
      create: async (terms) => createBatchBuyer({ ...f.a.buyerOptions, terms }),
      observe: f.a.sellerOptions.observe,
      availableBalance: async () => '20000',
    }),
  });
  t.after(host.close);
  const offer = f.offers[0]!;
  await assert.rejects(
    host.execute(
      await offer.quote(2),
      offer.input,
      new AbortController().signal,
    ),
    { code: SESSION_CODES.REPLACEMENT_REQUIRED },
  );
  assert.deepEqual(f.a.calls, calls);
  const decide = (replacementAuthorized: boolean) =>
    paidChannelEligibility(
      { GYBLOS_HOME: f.a.root },
      {
        payer: f.a.terms.buyer,
        network: f.a.terms.network,
        mint: f.a.terms.mint,
        nodeId: f.a.terms.sellerNodeId,
        owner: f.a.terms.owner,
        maxAtomic: '100',
        renewalPolicy: {
          depositAtomic: '10000',
          whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
        },
        replacementAuthorized,
      },
      f.a.now,
      async () => SESSION_STATES.OPEN,
      new AbortController().signal,
    );
  assert.equal(
    (await decide(false)).blocker,
    SESSION_CODES.REPLACEMENT_REQUIRED,
  );
  assert.equal((await decide(true)).blocker, null);
});

void test('the Desktop worker channel settings read refuses a profile the buyer would refuse', async (t) => {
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
  const text = await readFile(path, 'utf8');
  const invalid = text.replace(
    /^continue_budget_usdc = .*$/m,
    'continue_budget_usdc = "0.5"',
  );
  assert.notEqual(invalid, text);
  await writeFile(path, invalid);
  assert.equal(await channelSettingsJson(fixture.environment), undefined);
});
