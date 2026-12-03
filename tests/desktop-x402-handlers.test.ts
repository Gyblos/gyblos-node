// A foreign renderer cannot read spending metadata, issue requests or open arbitrary links.
import assert from 'node:assert/strict';
import test from 'node:test';

import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { X402_ACTION } from '@gyblos/desktop/x402-model';

import { devnetClient } from './support/desktop-network';

void test('only the owning main frame may access the x402 bridge', async () => {
  let reads = 0;
  let opened = 0;
  const budget = new X402Budget({
    read: async () => {
      reads++;
      return undefined;
    },
    write: async () => {},
  });
  const client = devnetClient(budget);
  const contents = {};
  const mainFrame = {};
  const handler = createX402Handlers(
    client,
    budget,
    {
      contents,
      mainFrame: () => mainFrame,
      destroyed: () => false,
    },
    async () => {
      opened++;
    },
  );
  await assert.rejects(() =>
    handler({ sender: {}, senderFrame: mainFrame }, [
      { action: X402_ACTION.STATUS },
    ]),
  );
  await assert.rejects(() =>
    handler({ sender: contents, senderFrame: {} }, [
      { action: X402_ACTION.STATUS },
    ]),
  );
  assert.equal(reads, 0);
  const result = await handler({ sender: contents, senderFrame: mainFrame }, [
    { action: X402_ACTION.STATUS },
  ]);
  assert.equal(result.summary.available, true);
  assert.equal(reads, 1);
  const refused = await handler({ sender: contents, senderFrame: mainFrame }, [
    {
      action: X402_ACTION.EXPLORER,
      id: 'https://example.com/',
    },
  ]);
  assert.ok(refused.error);
  assert.equal(opened, 0);
});

void test('buyer startup actions report the buyer startup failure instead of a generic error', async () => {
  const budget = new X402Budget({
    read: async () => undefined,
    write: async () => {},
  });
  const client = devnetClient(budget);
  const frame = {};
  const startup = async (): Promise<never> => {
    throw new Error('synthetic startup failure');
  };
  const handle = createX402Handlers(
    client,
    budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    { start: startup, configure: startup, configureRenewal: startup },
  );
  const run = (input: Record<string, unknown>) =>
    handle({ sender: frame, senderFrame: frame }, [input]);
  for (const input of [
    { action: X402_ACTION.START_BUYER },
    { action: X402_ACTION.CONFIGURE_PAID, maxAtomic: '1000000' },
    {
      action: X402_ACTION.CONFIGURE_RENEWAL,
      policyId: 'synthetic-policy',
      limitAtomic: null,
    },
  ]) {
    const result = await run(input);
    assert.match(
      result.error ?? '',
      /Unable to start the local buyer/,
      `${String(input.action)} must not fall through to the generic error`,
    );
  }
});
