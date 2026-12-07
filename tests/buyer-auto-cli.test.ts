import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import test from 'node:test';

import { setBuyerWhenExhausted } from '@gyblos/buyer/auto-settings';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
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

void test('when-exhausted stop pins the open channel and continue replaces the pin without silent pinning', async (t) => {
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
  const withoutContinuation: Record<string, unknown> = { ...before.session };
  delete withoutContinuation.renewalBudgetAtomic;
  await setBuyerWhenExhausted(environment, {
    mode: CHANNEL_WHEN_EXHAUSTED.STOP,
  });
  assert.deepEqual(await read(), {
    ...before,
    session: {
      ...withoutContinuation,
      fundedChannelId: channelId,
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.STOP,
    },
  });
  await setBuyerWhenExhausted(environment, {
    mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    budgetAtomic: '3000000',
  });
  assert.deepEqual(await read(), {
    ...before,
    session: {
      ...withoutContinuation,
      renewalBudgetAtomic: '3000000',
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
    },
  });
  await setBuyerWhenExhausted(environment, {
    mode: CHANNEL_WHEN_EXHAUSTED.ASK,
  });
  const asked = await read();
  assert.equal(asked.session.whenExhausted, CHANNEL_WHEN_EXHAUSTED.ASK);
  assert.equal(asked.session.renewalBudgetAtomic, undefined);
  assert.equal(Object.hasOwn(asked.session, 'fundedChannelId'), false);
});

void test('when-exhausted stop requires an open unexpired channel and single-channel mode', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  await assert.rejects(
    setBuyerWhenExhausted(fixture.environment, {
      mode: CHANNEL_WHEN_EXHAUSTED.STOP,
    }),
    { message: /open, unexpired funded channel/ },
  );
  const before = await readBuyerConfig<ReturnType<typeof buildBuyerInit>>(
    fixture.path,
  );
  const pooledSession: Record<string, unknown> = { ...before.session };
  delete pooledSession.renewalBudgetAtomic;
  delete pooledSession.whenExhausted;
  await writeBuyerConfig(fixture.path, {
    ...before,
    session: { ...pooledSession, totalDepositAtomic: '3000000' },
  });
  await assert.rejects(
    setBuyerWhenExhausted(fixture.environment, {
      mode: CHANNEL_WHEN_EXHAUSTED.STOP,
    }),
    { message: /single-channel mode/ },
  );
});
