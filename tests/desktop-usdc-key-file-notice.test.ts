import assert from 'node:assert/strict';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test } from 'node:test';

import { desktopAgentPaths } from '@gyblos/config/home-desktop';
import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { createUsdcApiHandlers } from '@gyblos/desktop/usdc-api-handlers';
import * as usdcApi from '@gyblos/desktop/usdc-api-model';
import { AGENT_TOOLS } from '@gyblos/node/agent-setup';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_ACTION } from '@gyblos/protocol/buyer-api-keys';

import { desktopAgentFixture } from './support/desktop-agent';

void test('the key file notice shows where an error would show, and an error takes its place', () => {
  const unsaved = { ...usdcApi.emptyUsdcApi(), keyFileUnsaved: true };
  assert.equal(usdcApi.usdcApiNotice(usdcApi.emptyUsdcApi()), null);
  assert.equal(
    usdcApi.usdcApiNotice(unsaved),
    usdcApi.USDC_AGENT_ERRORS.KEY_UNSAVED,
  );
  assert.equal(
    usdcApi.usdcApiNotice({
      ...unsaved,
      error: 'Could not confirm API key status.',
    }),
    'Could not confirm API key status.',
  );
});

void test('the key file flag must be a boolean and cannot describe a missing snapshot', () => {
  assert.deepEqual(
    usdcApi.parseUsdcApiState({
      ...usdcApi.emptyUsdcApi(),
      keyFileUnsaved: false,
    }),
    usdcApi.emptyUsdcApi(),
  );
  assert.throws(() =>
    usdcApi.parseUsdcApiState({
      ...usdcApi.emptyUsdcApi(),
      keyFileUnsaved: 'yes',
    }),
  );
  assert.throws(() =>
    usdcApi.parseUsdcApiState({
      ...usdcApi.emptyUsdcApi(),
      keyFileUnsaved: true,
    }),
  );
});

void test('the unsaved key file notice follows the buyer in use and saves only that buyer keys', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const scope = { network: DEVNET, mint: DEVNET_USDC };
  const memory = () => {
    let stored: string | undefined;
    return {
      read: async () => stored,
      write: async (text: string) => {
        stored = text;
      },
    };
  };
  let keys = await createBuyerApiKeys({
    scope: { ...scope, payer: '2'.repeat(32) },
    files: memory(),
  });
  let policy: BuyerApiPolicy = {
    version: BUYER_API.VERSION,
    policyId: f.client.policy()?.policyId ?? '',
    model: 'synthetic-model',
    maxTokens: 128,
    maxAtomic: '0',
    ...scope,
    payer: '2'.repeat(32),
  };
  const contents = {};
  const frame = {};
  const event = { sender: contents, senderFrame: frame };
  const host = createUsdcApiHandlers(
    {
      policy: () => policy,
      manageApiKeys: async (command) => {
        const created =
          command?.action === BUYER_KEY_ACTION.CREATE
            ? await keys.create(command.name, command.limitAtomic)
            : undefined;
        const snapshot = await keys.snapshot();
        return {
          snapshot: { ...snapshot, scope: { ...scope, payer: policy.payer } },
          created,
          url: 'http://127.0.0.1:8000/v1',
          model: 'synthetic-model',
        };
      },
    },
    { contents, mainFrame: () => frame, destroyed: () => false },
    () => undefined,
    f.files,
  );
  try {
    const created = usdcApi.parseUsdcApiState(
      await host.run(event, [
        {
          action: usdcApi.USDC_API_ACTION.CREATE,
          policyId: policy.policyId,
          name: 'First buyer key',
          limitAtomic: '0',
        },
      ]),
    );
    const first = created.snapshot?.keys[0]?.id;
    assert.ok(first);
    assert.equal(created.keyFileUnsaved, true);
    await keys.close();
    keys = await createBuyerApiKeys({
      scope: { ...scope, payer: '3'.repeat(32) },
      files: memory(),
    });
    policy = { ...policy, payer: '3'.repeat(32) };
    const moved = usdcApi.parseUsdcApiState(
      await host.run(event, [{ action: usdcApi.USDC_API_ACTION.STATUS }]),
    );
    assert.equal(moved.keyFileUnsaved, false);
    await rm(paths.directory);
    const second = usdcApi.parseUsdcApiState(
      await host.run(event, [
        {
          action: usdcApi.USDC_API_ACTION.CREATE,
          policyId: policy.policyId,
          name: 'Second buyer key',
          limitAtomic: '0',
        },
      ]),
    );
    const current = second.snapshot?.keys[0]?.id;
    assert.ok(current);
    assert.equal(second.keyFileUnsaved, false);
    await stat(paths.stored(current));
    await assert.rejects(stat(paths.stored(first)));
  } finally {
    host.close();
    await keys.close();
  }
});

void test('a connect that saves the key file and then fails on the tool file clears the unsaved notice', async (t) => {
  const f = await desktopAgentFixture();
  t.after(() => f.close());
  const paths = desktopAgentPaths(f.files.profile);
  await mkdir(dirname(paths.directory), { recursive: true });
  await rm(paths.directory, { recursive: true, force: true });
  await writeFile(paths.directory, 'not a folder');
  const created = await f.host.run(f.event, [
    {
      action: usdcApi.USDC_API_ACTION.CREATE,
      policyId: f.client.policy()?.policyId,
      name: 'Stale notice key',
      limitAtomic: '0',
    },
  ]);
  const id = created.snapshot?.keys.find((key) => key.id !== f.id)?.id;
  assert.ok(id);
  assert.equal(created.keyFileUnsaved, true);
  const copied = await f.run(usdcApi.USDC_API_ACTION.COPY_KEY, undefined, id);
  assert.equal(copied.error, null);
  const secret = f.copied.at(-1);
  await rm(paths.directory);
  await writeFile(f.environment.PI_CODING_AGENT_DIR, 'not a folder');
  const failed = await f.run(
    usdcApi.USDC_API_ACTION.WRITE_AGENT,
    AGENT_TOOLS.PI,
    id,
  );
  assert.notEqual(failed.error, null);
  assert.equal(failed.setup, undefined);
  assert.equal(failed.keyFileUnsaved, false);
  assert.equal(await readFile(paths.stored(id), 'utf8'), secret);
  await assert.rejects(stat(paths.key(AGENT_TOOLS.PI, id)));
});
