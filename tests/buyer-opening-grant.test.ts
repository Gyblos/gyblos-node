import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import test from 'node:test';

import { setBuyerExistingChannelOnly } from '@gyblos/buyer/auto-settings';
import {
  armBuyerOpeningGrant,
  effectiveFundedChannelId,
  grantAuthorizes,
  openingGrantView,
  parseOpeningGrantRequest,
} from '@gyblos/buyer/opening-grant';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { OPENING_STATES } from '@gyblos/node/constants';
import { desktopOpening } from '@gyblos/node/desktop-opening';

import { sessionRig } from './support/batch-session';
import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';

const grantInput = {
  questionDigest: 'cd'.repeat(32),
  sellerNodeId,
  owner,
  depositAtomic: '10000',
  lifetimeMs: 3600000,
  perResponseMax: '50000',
};

async function pinnedFixture(t: test.TestContext) {
  const rig = await sessionRig({ sellerNodeId });
  t.after(rig.dispose);
  const environment = { GYBLOS_HOME: rig.root };
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment, prepareRole: async () => role() },
  );
  await rig.open();
  const channelId = rig.buyer.snapshot().channelId;
  assert.ok(channelId);
  await setBuyerExistingChannelOnly(environment, true);
  return { rig, environment, channelId };
}

void test('arming a replacement grant needs init and the existing-channel-only pin', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await assert.rejects(armBuyerOpeningGrant(fixture.environment, grantInput), {
    message: 'Run `gyblos buyer init` first.',
  });
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  await assert.rejects(armBuyerOpeningGrant(fixture.environment, grantInput), {
    message: /Existing-channel-only mode is not enabled/,
  });
});

void test('a valid grant arms with the pinned channel as its previous channel', async (t) => {
  const { environment, channelId } = await pinnedFixture(t);
  const intent = await armBuyerOpeningGrant(environment, grantInput);
  assert.match(intent, /^[0-9a-f-]{36}$/);
  const view = await openingGrantView(environment, intent);
  assert.equal(view?.state, OPENING_STATES.ARMED);
  assert.deepEqual(view?.grant, {
    ...grantInput,
    previousChannelId: channelId,
  });
  assert.equal(
    grantAuthorizes(view, {
      pin: channelId,
      nodeId: sellerNodeId,
      owner,
      maxAtomic: '50000',
      questionDigest: grantInput.questionDigest,
    }),
    true,
  );
  assert.equal(
    grantAuthorizes(view, {
      pin: channelId,
      nodeId: sellerNodeId,
      owner,
      maxAtomic: '50001',
    }),
    false,
  );
  assert.equal(
    grantAuthorizes(view, {
      pin: channelId,
      nodeId: sellerNodeId,
      owner,
      maxAtomic: '50000',
      questionDigest: 'ff'.repeat(32),
    }),
    false,
  );
  assert.equal(
    await effectiveFundedChannelId(environment, channelId),
    channelId,
  );
});

void test('grant ceilings and malformed requests are refused before arming', async (t) => {
  const { environment } = await pinnedFixture(t);
  await assert.rejects(
    armBuyerOpeningGrant(environment, {
      ...grantInput,
      lifetimeMs: 7_200_000,
    }),
    { message: /exceeds the deposit or lifetime ceiling/ },
  );
  await assert.rejects(
    armBuyerOpeningGrant(environment, { ...grantInput, depositAtomic: '0' }),
    { message: 'Invalid replacement grant.' },
  );
  await assert.rejects(
    armBuyerOpeningGrant(environment, { ...grantInput, lifetimeMs: 1 }),
    { message: 'Invalid replacement grant.' },
  );
  assert.throws(() => parseOpeningGrantRequest(null), {
    message: 'Invalid replacement grant.',
  });
});

void test('a used grant moves the effective pin to its replacement channel', async (t) => {
  const { environment, channelId } = await pinnedFixture(t);
  const intent = await armBuyerOpeningGrant(environment, grantInput);
  const replacement = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  await desktopOpening(environment).begin(intent);
  assert.equal(
    await effectiveFundedChannelId(environment, channelId),
    channelId,
  );
  await desktopOpening(environment).consume(intent, {
    channelId: replacement,
    sellerNodeId,
    requestId: 'ef'.repeat(16),
    baseAtomic: '0',
    previousChannelId: channelId,
  });
  assert.equal(
    await effectiveFundedChannelId(environment, channelId),
    replacement,
  );
  assert.equal(
    await effectiveFundedChannelId(environment, undefined),
    undefined,
  );
  const view = await openingGrantView(environment, intent);
  assert.equal(view?.state, OPENING_STATES.USED);
  assert.equal(
    grantAuthorizes(view, {
      pin: channelId,
      nodeId: sellerNodeId,
      owner,
      maxAtomic: '50000',
    }),
    false,
  );
  const second = await armBuyerOpeningGrant(environment, grantInput);
  const secondView = await openingGrantView(environment, second);
  assert.equal(secondView?.grant?.previousChannelId, replacement);
  assert.equal(
    grantAuthorizes(secondView, {
      pin: replacement,
      nodeId: sellerNodeId,
      owner,
      maxAtomic: '50000',
    }),
    true,
  );
  assert.equal(
    await effectiveFundedChannelId(environment, channelId),
    replacement,
  );
});

void test('the CLI arms one grant and prints its intent', async (t) => {
  const { environment, channelId } = await pinnedFixture(t);
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', ...args],
      { env: { ...process.env, ...environment }, encoding: 'utf8' },
    );
  const armed = run('authorize', JSON.stringify(grantInput));
  assert.equal(armed.status, 0, armed.stderr);
  const intent = armed.stdout.trim();
  assert.match(
    intent,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  const view = await openingGrantView(environment, intent);
  assert.equal(view?.state, OPENING_STATES.ARMED);
  assert.equal(view?.grant?.previousChannelId, channelId);
  assert.equal(run('authorize').status, 1);
  assert.equal(run('authorize', 'not json').status, 1);
});

void test('a later intent without a grant keeps the effective pin on the replacement', async (t) => {
  const { environment, channelId } = await pinnedFixture(t);
  const replacement = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const opening = desktopOpening(environment);
  const granted = await armBuyerOpeningGrant(environment, grantInput);
  await opening.begin(granted);
  await opening.consume(granted, {
    channelId: replacement,
    sellerNodeId,
    requestId: 'ef'.repeat(16),
    baseAtomic: '0',
    previousChannelId: channelId,
  });
  const legacy = await armBuyerOpeningGrant(environment, grantInput);
  await opening.begin(legacy);
  await opening.consume(legacy, {
    channelId: replacement,
    sellerNodeId,
    requestId: 'ef'.repeat(16),
    baseAtomic: '0',
  });
  assert.equal(
    await effectiveFundedChannelId(environment, channelId),
    replacement,
  );
});
