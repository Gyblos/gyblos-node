import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import test from 'node:test';

import {
  setBuyerWhenExhausted,
  withAutoPrices,
} from '@gyblos/buyer/auto-settings';
import { loadBuyerSelectionConfig } from '@gyblos/buyer/buyer-config-file';
import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { buildBuyerInit, initializeBuyer } from '@gyblos/node/buyer-init';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { withBuyerRuntime } from '@gyblos/node/buyer-runtime';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { sessionRig } from './support/batch-session';
import { readBuyerConfig } from './support/buyer-config';
import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';

void test('two-rate Auto edits retain a stricter cached input cap through disable and lower it with input', () => {
  const initial = buildBuyerInit({
    ...answers(),
    sellerNodeId: '',
    sellerOwner: '',
    maxUsdc: '0.01',
  });
  const rates = { inputAtomicPerMtok: '10', outputAtomicPerMtok: '20' };
  for (const [cap, expected] of [
    ['0', '0'],
    ['5', '3'],
  ] as const) {
    const on = withAutoPrices(initial, {
      ...rates,
      cachedInputAtomicPerMtok: cap,
    });
    const off = withAutoPrices(on, null);
    const edited = withAutoPrices(off, { ...rates, inputAtomicPerMtok: '3' });
    assert.equal(
      edited.request?.priceCeilings.cachedInputAtomicPerMtok,
      expected,
    );
  }
});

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
  const text = await readFile(fixture.path, 'utf8');
  await writeFile(
    fixture.path,
    text.replace(
      '[request.price_ceilings]',
      '$&\ncached_input_usdc_per_mtok = "0"',
    ),
  );
  const disabled = run('off');
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.deepEqual((await read()).discovery, before.discovery);
  const edited = run('0.04', '0.2');
  assert.equal(edited.status, 0, edited.stderr);
  const saved = await loadBuyerSelectionConfig(fixture.environment);
  assert.deepEqual(saved?.request.priceCeilings, {
    inputAtomicPerMtok: '40000',
    outputAtomicPerMtok: '200000',
    cachedInputAtomicPerMtok: '0',
  });
});

void test('when-exhausted stop stores only the mode without a limit, and ask keeps the limit of continue', async (t) => {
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
  assert.equal(
    Reflect.get(asked.session, 'savedRenewalBudgetAtomic'),
    '3000000',
  );
  assert.equal(Object.hasOwn(asked.session, 'fundedChannelId'), false);
});

void test('when-exhausted stop needs no open channel and removes total_deposit_usdc from the config', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0.01' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  await setBuyerWhenExhausted(fixture.environment, {
    mode: CHANNEL_WHEN_EXHAUSTED.STOP,
  });
  const text = await readFile(fixture.path, 'utf8');
  await writeFile(
    fixture.path,
    text.replace('lifetime_ms', 'total_deposit_usdc = "3"\nlifetime_ms'),
  );
  await assert.rejects(loadBuyerSelectionConfig(fixture.environment), {
    code: BUYER_SELECTION_CODES.TOTAL_DEPOSIT_RETIRED,
  });
  await setBuyerWhenExhausted(fixture.environment, {
    mode: CHANNEL_WHEN_EXHAUSTED.STOP,
  });
  assert.equal(await readFile(fixture.path, 'utf8'), text);
});
