import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { desktopPermissions } from '@gyblos/buyer/session-manager';
import {
  channelSettingsJson,
  writeLegacyRenewalJson,
} from '@gyblos/buyer/sidecar-settings';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { desktopOpening } from '@gyblos/node/desktop-opening';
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
import { answers, home, role } from './support/buyer-init';
import { multisellerLoopback } from './support/multiseller-session';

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
  const decide = (replacementConfirmed: boolean) =>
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
        replacementConfirmed,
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
  const decide = (replacementConfirmed: boolean) =>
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
        replacementConfirmed,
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

void test('a per-turn Desktop opening intent allows a seller switch but is not a replacement confirmation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-consent-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const intent = randomUUID();
  await desktopOpening(process.env).arm(intent);
  const openingIntent = new AsyncLocalStorage<string | undefined>();
  const permissions = desktopPermissions(
    { selections: new Map(), sending: new Map(), openingIntent },
    true,
  );
  const requestId = '00'.repeat(16);
  assert.equal(
    await openingIntent.run(intent, () =>
      permissions.switchingAllowed(requestId),
    ),
    true,
  );
  assert.equal(
    await openingIntent.run(intent, () => permissions.replacementAllowed()),
    false,
  );
});

void test('an approved seller switch after earlier continuations still replaces the channel within the continuation total', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const inspect = async () => {
    const stored = await inspectBatchSession(f.a.buyerOptions.paths);
    return stored && { ...stored, priorSpentAtomic: '15000' };
  };
  const host = createBuyerSessionManager({
    ...f.options,
    policy: {
      depositAtomic: '10000',
      renewalBudgetAtomic: '50000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    switchingAllowed: async () => true,
    replacementAllowed: async () => false,
    inspect,
    backend: async () => ({
      inspect,
      create: async () => f.a.buyer,
      observe: f.a.sellerOptions.observe,
      availableBalance: async () => '20000',
      renew: async () => {
        throw new Error('switch renewal reached');
      },
    }),
  });
  t.after(host.close);
  const signal = new AbortController().signal;
  await host.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await assert.rejects(
    host.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal),
    { message: 'switch renewal reached' },
  );
});

void test('in Ask mode an approved seller switch keeps one deposit as its total authority', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const inspect = async () => {
    const stored = await inspectBatchSession(f.a.buyerOptions.paths);
    return stored && { ...stored, priorSpentAtomic: '15000' };
  };
  const host = createBuyerSessionManager({
    ...f.options,
    policy: {
      depositAtomic: '10000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    },
    switchingAllowed: async () => true,
    replacementAllowed: async () => false,
    inspect,
    backend: async () => ({
      inspect,
      create: async () => f.a.buyer,
      observe: f.a.sellerOptions.observe,
      availableBalance: async () => '20000',
      renew: async () => assert.fail('an Ask switch past one deposit'),
    }),
  });
  t.after(host.close);
  const signal = new AbortController().signal;
  await host.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await assert.rejects(
    host.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal),
    { code: SESSION_CODES.LIMIT },
  );
});

void test('a seller switch the wallet and refund cannot fund keeps the current channel open', async (t) => {
  const f = await multisellerLoopback();
  t.after(f.close);
  const inspect = () => inspectBatchSession(f.a.buyerOptions.paths);
  let balance = '20000';
  let policy = {
    depositAtomic: '10000',
    renewalBudgetAtomic: '50000',
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    lifetimeMs: 3600000,
    withdrawDelaySeconds: 900,
  };
  const host = createBuyerSessionManager({
    ...f.options,
    get policy() {
      return policy;
    },
    switchingAllowed: async () => true,
    inspect,
    backend: async () => ({
      inspect,
      create: async () => f.a.buyer,
      observe: f.a.sellerOptions.observe,
      availableBalance: async () => balance,
      renew: async () => assert.fail('an unfundable switch'),
    }),
  });
  t.after(host.close);
  const signal = new AbortController().signal;
  await host.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  balance = '0';
  policy = { ...policy, depositAtomic: '30000' };
  await assert.rejects(
    host.execute(await f.offers[1]!.quote(2), f.offers[1]!.input, signal),
    { code: SESSION_CODES.LIMIT },
  );
  assert.equal((await inspect())?.snapshot.state, SESSION_STATES.OPEN);
});

void test('the legacy Desktop renewal setter maps off to Ask, an amount to Continue, and refuses malformed input', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const settings = async () =>
    JSON.parse((await channelSettingsJson(fixture.environment))!);
  assert.equal(await writeLegacyRenewalJson(fixture.environment, 'null'), true);
  assert.deepEqual(await settings(), {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.ASK,
    continueBudgetAtomic: null,
    channelId: null,
  });
  assert.equal(
    await writeLegacyRenewalJson(fixture.environment, '"3000000"'),
    true,
  );
  assert.deepEqual(await settings(), {
    whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    continueBudgetAtomic: '3000000',
    channelId: null,
  });
  const before = await settings();
  for (const malformed of ['"-1"', '"1.5"', '{}', 'not json', undefined])
    assert.equal(
      await writeLegacyRenewalJson(fixture.environment, malformed),
      false,
    );
  assert.deepEqual(await settings(), before);
});
