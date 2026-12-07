// Owner IPC exchanges validated metadata only; tool and operator credentials never reach the renderer.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { apiExample } from '@gyblos/desktop/api-example';
import { createUsdcApiHandlers } from '@gyblos/desktop/usdc-api-handlers';
import {
  emptyUsdcApi,
  parseUsdcApiState,
  USDC_API_ACTION,
  usdcApiAmount,
  usdcApiKeyListDetail,
} from '@gyblos/desktop/usdc-api-model';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
} from '@gyblos/protocol/buyer-api-keys';

void test('USDC key status binds actions to the displayed buyer policy and rejects secret-bearing fields', () => {
  assert.deepEqual(parseUsdcApiState(emptyUsdcApi()), emptyUsdcApi());
  const state = {
    ...emptyUsdcApi(),
    policyId: '00000000-0000-4000-8000-000000000001',
    snapshot: {
      version: BUYER_API_KEYS.VERSION,
      scope: {
        network: 'synthetic',
        mint: '1'.repeat(32),
        payer: '2'.repeat(32),
      },
      keys: [],
      blocked: false,
    },
    url: 'http://127.0.0.1:8000/v1',
    model: 'synthetic-model',
  };
  assert.deepEqual(parseUsdcApiState(state), state);
  assert.throws(() => parseUsdcApiState({ ...state, secret: 'synthetic' }));
  assert.throws(() => parseUsdcApiState({ ...state, policyId: null }));
});
void test('the key list hides old consumption and Active status after a failed refresh', async () => {
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope: {
      network: 'synthetic',
      mint: '1'.repeat(32),
      payer: '2'.repeat(32),
    },
  });
  try {
    const key = await keys.create('Synthetic tools', '100');
    const state = {
      ...emptyUsdcApi(),
      snapshot: await keys.snapshot(),
      error: 'Status unavailable',
    };
    const html = usdcApiKeyListDetail(state, state.snapshot.keys[0]!);
    assert.match(html, /Status unavailable/);
    assert.doesNotMatch(html, /Active|0 atomic units/);
  } finally {
    await keys.close();
  }
});
void test('the owner copies a newly created delegated secret without exposing it to renderer state', async () => {
  const scope = {
    network: 'synthetic',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope,
  });
  let policy: BuyerApiPolicy = {
    version: 1,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'synthetic-model',
    maxTokens: 128,
    maxAtomic: '1000',
    ...scope,
  };
  const contents = {};
  const frame = {};
  let clipboard = '';
  let commands = 0;
  const host = createUsdcApiHandlers(
    {
      policy: () => policy,
      manageApiKeys: async (command) => {
        if (command) commands++;
        const created =
          command?.action === BUYER_KEY_ACTION.CREATE
            ? await keys.create(command.name, command.limitAtomic)
            : undefined;
        if (command?.action === BUYER_KEY_ACTION.REVOKE)
          await keys.revoke(command.id);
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
  try {
    const state = parseUsdcApiState(
      await host.run(event, [
        {
          action: 'create',
          policyId: policy.policyId,
          name: 'Coding tools',
          limitAtomic: '100',
        },
      ]),
    );
    const id = state.snapshot?.keys[0]?.id;
    assert.ok(id);
    assert.doesNotMatch(JSON.stringify(state), /gyb_|secret/);
    assert.doesNotMatch(JSON.stringify(state), /[0-9a-f]{64}/);
    assert.equal(Object.hasOwn(state.snapshot?.keys[0] ?? {}, 'digest'), false);
    assert.equal(state.copyable[0], id);
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_KEY, policyId: policy.policyId, id },
    ]);
    assert.match(clipboard, BUYER_API_KEYS.TOKEN_PATTERN);
    assert.equal(keys.authenticate(clipboard), id);
    const secret = clipboard;
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_EXAMPLE, policyId: policy.policyId, id },
    ]);
    assert.doesNotMatch(clipboard, new RegExp(secret));
    assert.match(clipboard, /GYBLOS_API_KEY/);
    await assert.rejects(
      host.run({ ...event, senderFrame: {} }, [{ action: 'status' }]),
    );
    const staleId = policy.policyId;
    policy = { ...policy, policyId: '00000000-0000-4000-8000-000000000002' };
    const stale = await host.run(event, [
      {
        action: 'create',
        policyId: staleId,
        name: 'Bypass',
        limitAtomic: '1000',
      },
    ]);
    assert.ok(stale.error);
    assert.equal(commands, 1);
    const revoked = await host.run(event, [
      { action: 'revoke', policyId: policy.policyId, id },
    ]);
    assert.equal(
      revoked.snapshot?.keys.some((key) => key.id === id),
      false,
    );
    assert.equal(revoked.snapshot?.retired?.count, 1);
    assert.deepEqual(revoked.copyable, []);
    assert.equal(keys.authenticate(secret), undefined);
  } finally {
    host.close();
    await keys.close();
  }
});

void test('a created secret stays copyable when the buyer moves its unused keys to the protected wallet', async () => {
  const scope = {
    network: 'synthetic',
    mint: '1'.repeat(32),
    payer: '2'.repeat(32),
  };
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope,
  });
  let policy: BuyerApiPolicy | null = {
    version: 1,
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'synthetic-model',
    maxTokens: 128,
    maxAtomic: '0',
    ...scope,
  };
  const contents = {};
  const frame = {};
  let clipboard = '';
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
          snapshot: { ...snapshot, scope: { ...scope, payer: policy!.payer } },
          created,
          url: 'http://127.0.0.1:8000/v1',
          model: 'synthetic-model',
        };
      },
    },
    { contents, mainFrame: () => frame, destroyed: () => false },
    (text) => {
      clipboard = text;
    },
  );
  const event = { sender: contents, senderFrame: frame };
  try {
    const created = parseUsdcApiState(
      await host.run(event, [
        {
          action: 'create',
          policyId: policy.policyId,
          name: 'Coding tools',
          limitAtomic: '100',
        },
      ]),
    );
    const id = created.snapshot?.keys[0]?.id;
    assert.ok(id);
    policy = null;
    await host.run(event, [{ action: 'status' }]).catch(() => undefined);
    policy = {
      version: 1,
      policyId: '00000000-0000-4000-8000-000000000002',
      model: 'synthetic-model',
      maxTokens: 128,
      maxAtomic: '0',
      ...scope,
      payer: '3'.repeat(32),
    };
    const moved = parseUsdcApiState(
      await host.run(event, [{ action: 'status' }]),
    );
    assert.deepEqual(moved.copyable, [id]);
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_KEY, policyId: policy.policyId, id },
    ]);
    assert.equal(keys.authenticate(clipboard), id);
  } finally {
    host.close();
    await keys.close();
  }
});
void test('API key table amounts use compact exact decimals without trimming atomic units', () => {
  const scope = { network: DEVNET, mint: DEVNET_USDC, payer: 'synthetic' };
  assert.equal(usdcApiAmount('2000', scope), '0.002 USDC');
  assert.equal(usdcApiAmount('10000000', scope), '10 USDC');
  assert.equal(usdcApiAmount('1', scope), '0.000001 USDC');
  assert.equal(
    usdcApiAmount('1000', { ...scope, mint: 'other' }),
    '1000 atomic units',
  );
});

void test('the API example is one shell-safe request with literal model data', () => {
  const model = "synthetic'$(printf unsafe)";
  const example = apiExample({
    url: 'http://127.0.0.1:12345/v1',
    model,
  });
  const script =
    'curl() { printf "%s\\n" "$@"; }; GYBLOS_API_KEY=synthetic-token;\n' +
    example;
  const args = execFileSync('bash', ['-c', script], { encoding: 'utf8' })
    .trim()
    .split('\n');
  assert.deepEqual(args, [
    'http://127.0.0.1:12345/v1/chat/completions',
    '--header',
    'Authorization: Bearer synthetic-token',
    '--header',
    'Content-Type: application/json',
    '--data',
    JSON.stringify({ model, messages: [{ role: 'user', content: 'Hello' }] }),
  ]);
});
