import assert from 'node:assert/strict';
import { readFile, rm, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { channelSettingsJson } from '@gyblos/buyer/sidecar-settings';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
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
