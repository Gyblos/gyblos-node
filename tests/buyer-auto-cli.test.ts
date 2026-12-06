import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import test from 'node:test';

import {
  setBuyerExistingChannelOnly,
  setBuyerRenewalBudget,
} from '@gyblos/buyer/auto-settings';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { withBuyerRuntime } from '@gyblos/node/buyer-runtime';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { sessionRig } from './support/batch-session';
import { readBuyerConfig, writeBuyerConfig } from './support/buyer-config';
import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';

void test('the Auto CLI updates only discovery and explicit tariffs and refuses malformed changes', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const input = {
    ...answers(),
    sellerNodeId: '',
    sellerOwner: '',
    maxUsdc: '0.01',
  };
  await initializeBuyer(input, {
    environment: fixture.environment,
    prepareRole: async () => role(),
  });
  const read = () =>
    readBuyerConfig<ReturnType<typeof buildBuyerInit>>(fixture.path);
  const run = (...args: string[]) =>
    spawnSync(
      process.execPath,
      ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', 'auto', ...args],
      { env: { ...process.env, ...fixture.environment }, encoding: 'utf8' },
    );
  const before = buildBuyerInit(input);
  const enabled = run('0.052', '0.208');
  assert.equal(enabled.status, 0, enabled.stderr);
  const updated = await read();
  assert.deepEqual(updated, {
    ...before,
    discovery: { ...before.discovery, paidAuto: true },
    request: {
      ...before.request,
      priceCeilings: {
        inputAtomicPerMtok: '52000',
        outputAtomicPerMtok: '208000',
      },
    },
  });
  assert.notEqual(run('-1', '1').status, 0);
  assert.deepEqual(await read(), updated);
  assert.equal(run('off').status, 0);
  assert.deepEqual((await read()).discovery, before.discovery);
});

void test('operator renewal budget persists only while the home is stopped', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const read = () =>
    readBuyerConfig<ReturnType<typeof buildBuyerInit>>(fixture.path);
  const before = await read();
  await setBuyerRenewalBudget(fixture.environment, '3000000');
  assert.deepEqual(await read(), {
    ...before,
    session: { ...before.session, renewalBudgetAtomic: '3000000' },
  });
  const buyer = await withBuyerRuntime(fixture.environment, async () => ({
    close: async () => {},
  }));
  try {
    await assert.rejects(setBuyerRenewalBudget(fixture.environment, null), {
      code: NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE,
    });
  } finally {
    await buyer.close();
  }
  await setBuyerRenewalBudget(fixture.environment, null);
  assert.deepEqual(await read(), before);
});

void test('existing-channel-only needs a funded channel, excludes renewal and is saved only while the home is stopped', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const read = () =>
    readBuyerConfig<ReturnType<typeof buildBuyerInit>>(fixture.path);
  const before = await read();
  await assert.rejects(setBuyerExistingChannelOnly(fixture.environment, true), {
    message: /open, unexpired funded channel/,
  });
  for (const extra of [
    { renewalBudgetAtomic: '3000000' },
    { totalDepositAtomic: '3000000' },
  ]) {
    await writeBuyerConfig(fixture.path, {
      ...before,
      session: { ...before.session, ...extra },
    });
    await assert.rejects(
      setBuyerExistingChannelOnly(fixture.environment, true),
      { message: /single-channel mode without a renewal budget/ },
    );
  }
  await writeBuyerConfig(fixture.path, before);
  const pinned = {
    ...before,
    session: { ...before.session, fundedChannelId: owner },
  };
  await writeBuyerConfig(fixture.path, pinned);
  const buyer = await withBuyerRuntime(fixture.environment, async () => ({
    close: async () => {},
  }));
  try {
    await assert.rejects(
      setBuyerExistingChannelOnly(fixture.environment, false),
      { code: NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE },
    );
  } finally {
    await buyer.close();
  }
  assert.deepEqual(await read(), pinned);
  await setBuyerExistingChannelOnly(fixture.environment, false);
  assert.deepEqual(await read(), before);
});

void test('existing-channel-only saves the open channel and a later renewal budget replaces it', async (t) => {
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
  const path = rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig);
  const read = () => readBuyerConfig<ReturnType<typeof buildBuyerInit>>(path);
  const before = await read();
  await setBuyerExistingChannelOnly(environment, true);
  assert.deepEqual(await read(), {
    ...before,
    session: { ...before.session, fundedChannelId: channelId },
  });
  await setBuyerRenewalBudget(environment, '3000000');
  assert.deepEqual(await read(), {
    ...before,
    session: { ...before.session, renewalBudgetAtomic: '3000000' },
  });
});
