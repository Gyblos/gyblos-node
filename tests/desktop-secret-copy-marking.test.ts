import assert from 'node:assert/strict';
import test from 'node:test';

import { createUsdcApiHandlers } from '@gyblos/desktop/usdc-api-handlers';
import {
  parseUsdcApiState,
  USDC_API_ACTION,
} from '@gyblos/desktop/usdc-api-model';
import { WALLET_STATUS } from '@gyblos/desktop/wallet';
import { createWalletHandlers } from '@gyblos/desktop/wallet-handlers';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  BUYER_KEY_ACTION,
} from '@gyblos/protocol/buyer-api-keys';

const SECRET = 'synthetic-secret-value';
const ADDRESS = '11111111111111111111111111111111';

function walletBridge(writes: Array<{ text: string; secret: boolean }>) {
  const session = {
    summary: async () => ({
      status: WALLET_STATUS.READY,
      address: ADDRESS,
      backupVerified: false,
      fundingEnabled: false as const,
    }),
    collection: async () => {
      throw new Error('unused');
    },
    run: async () => {
      throw new Error('unused');
    },
    backup: async () => {
      throw new Error('unused');
    },
    copy: async (
      args: readonly unknown[],
      writeText: (text: string) => void,
    ) => {
      writeText(args[0] as string);
      return true;
    },
    hasStoredWallet: async () => {
      return true;
    },
    chooseRecovery: async () => {
      return null;
    },
    discardRecovery: () => {},
    activate: async () => {
      throw new Error('unused');
    },
    privateKey: async () => SECRET,
  };
  const frame = {};
  const contents = {};
  const handlers = createWalletHandlers(
    session,
    { contents, mainFrame: () => frame, destroyed: () => false },
    (text, secret) => writes.push({ text, secret: secret === true }),
    {
      location: async () => ({ folder: 'Documents', saved: null }),
      guide: async () => {},
      confirmPrivateKey: async () => true,
    },
  );
  return { handlers, event: { sender: contents, senderFrame: frame } };
}

void test('the private key copy is a secret and the public address copy is not', async () => {
  const writes: Array<{ text: string; secret: boolean }> = [];
  const { handlers, event } = walletBridge(writes);
  assert.equal(await handlers.copy(event, [ADDRESS]), true);
  assert.equal(await handlers.copyPrivateKey(event, [SECRET]), true);
  assert.deepEqual(writes, [
    { text: ADDRESS, secret: false },
    { text: SECRET, secret: true },
  ]);
});

void test('an API key copy is a secret while the URL and example copies are not', async () => {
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
    policyId: '00000000-0000-4000-8000-000000000001',
    model: 'synthetic-model',
    maxTokens: 128,
    maxAtomic: '1000',
    ...scope,
  };
  const contents = {};
  const frame = {};
  const copies: Array<{ value: string; secret: boolean }> = [];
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
    (value, secret) => copies.push({ value, secret: secret === true }),
  );
  const event = { sender: contents, senderFrame: frame };
  try {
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
    const id = created.copyable[0];
    assert.ok(id);
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_KEY, policyId: policy.policyId, id },
    ]);
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_URL, policyId: policy.policyId, id },
    ]);
    await host.run(event, [
      { action: USDC_API_ACTION.COPY_EXAMPLE, policyId: policy.policyId, id },
    ]);
    assert.equal(copies.length, 3);
    assert.match(copies[0]!.value, BUYER_API_KEYS.TOKEN_PATTERN);
    assert.deepEqual(
      copies.map((copy) => copy.secret),
      [true, false, false],
    );
  } finally {
    host.close();
    await keys.close();
  }
});
