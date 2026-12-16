import assert from 'node:assert/strict';
import test, { mock } from 'node:test';

import { createUsdcApiHandlers } from '@gyblos/desktop/usdc-api-handlers';
import {
  parseUsdcApiState,
  USDC_API_ACTION,
} from '@gyblos/desktop/usdc-api-model';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_ACTION } from '@gyblos/protocol/buyer-api-keys';

const DAY_MS = 24 * 60 * 60 * 1000;
const START = 1_800_000_000_000;

async function openKeyHost() {
  const scope = {
    network: 'synthetic',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope,
  });
  const policy: BuyerApiPolicy = {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000002',
    model: 'synthetic-model',
    maxTokens: 128,
    maxAtomic: '1000',
    ...scope,
  };
  const contents = {};
  const frame = {};
  let clipboard = 'untouched';
  const host = createUsdcApiHandlers(
    {
      policy: () => policy,
      manageApiKeys: async (command) => {
        const created =
          command?.action === BUYER_KEY_ACTION.CREATE
            ? await keys.create(command.name, command.limitAtomic)
            : undefined;
        return {
          snapshot: await keys.snapshot(),
          created,
          url: 'http://127.0.0.1:8000/v1',
          model: policy.model,
        };
      },
    },
    { contents, mainFrame: () => frame, destroyed: () => false },
    (text) => {
      clipboard = text;
    },
  );
  const event = { sender: contents, senderFrame: frame };
  return {
    host,
    event,
    policy,
    clipboard: () => clipboard,
    resetClipboard: () => {
      clipboard = 'untouched';
    },
    close: async () => {
      host.close();
      await keys.close();
    },
  };
}

void test('a created key stops being copyable after its copy window, even without a dismissal', async () => {
  const app = await openKeyHost();
  const { host, event, policy } = app;
  try {
    let now = START;
    mock.method(performance, 'now', () => now);
    const created = parseUsdcApiState(
      await host.run(event, [
        {
          action: USDC_API_ACTION.CREATE,
          policyId: policy.policyId,
          name: 'Coding tools',
          limitAtomic: '100',
        },
      ]),
    );
    const id = created.snapshot?.keys[0]?.id;
    assert.ok(id);
    const copied = await host.run(event, [
      { action: USDC_API_ACTION.COPY_KEY, policyId: policy.policyId, id },
    ]);
    assert.ok(!copied.error);
    assert.match(app.clipboard(), /^gyb_/);
    now += DAY_MS;
    const status = parseUsdcApiState(
      await host.run(event, [{ action: USDC_API_ACTION.STATUS }]),
    );
    assert.deepEqual(status.copyable, []);
    app.resetClipboard();
    const refused = await host.run(event, [
      { action: USDC_API_ACTION.COPY_KEY, policyId: policy.policyId, id },
    ]);
    assert.equal(refused.error, 'The full key can no longer be copied.');
    assert.equal(app.clipboard(), 'untouched');
  } finally {
    mock.restoreAll();
    await app.close();
  }
});

void test('a created key stops being copyable when the wall clock passes its window, even if the monotonic clock has not moved', async () => {
  const app = await openKeyHost();
  const { host, event, policy } = app;
  try {
    let wall = START;
    mock.method(performance, 'now', () => 0);
    mock.method(Date, 'now', () => wall);
    const created = parseUsdcApiState(
      await host.run(event, [
        {
          action: USDC_API_ACTION.CREATE,
          policyId: policy.policyId,
          name: 'Coding tools',
          limitAtomic: '100',
        },
      ]),
    );
    const id = created.snapshot?.keys[0]?.id;
    assert.ok(id);
    wall += DAY_MS;
    const status = parseUsdcApiState(
      await host.run(event, [{ action: USDC_API_ACTION.STATUS }]),
    );
    assert.deepEqual(status.copyable, []);
    const refused = await host.run(event, [
      { action: USDC_API_ACTION.COPY_KEY, policyId: policy.policyId, id },
    ]);
    assert.equal(refused.error, 'The full key can no longer be copied.');
    assert.equal(app.clipboard(), 'untouched');
  } finally {
    mock.restoreAll();
    await app.close();
  }
});
