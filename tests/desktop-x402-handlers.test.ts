// A foreign renderer cannot read spending metadata, issue requests or open arbitrary links.
import assert from 'node:assert/strict';
import test from 'node:test';

import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';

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
    { start: startup, configure: startup, configureWhenExhausted: startup },
  );
  const run = (input: Record<string, unknown>) =>
    handle({ sender: frame, senderFrame: frame }, [input]);
  for (const input of [
    { action: X402_ACTION.START_BUYER },
    { action: X402_ACTION.STATUS },
    { action: X402_ACTION.CONFIGURE_PAID, maxAtomic: '1000000' },
    {
      action: X402_ACTION.CONFIGURE_WHEN_EXHAUSTED,
      policyId: 'synthetic-policy',
      setting: { mode: CHANNEL_WHEN_EXHAUSTED.ASK },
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

void test('a blocked status still reports the spending review instead of the startup message', async () => {
  let saved = JSON.stringify({
    version: 1,
    pending: 'blocked-review',
    summary: {
      available: false,
      active: false,
      blocked: true,
      sessionId: null,
      policy: null,
      limitAtomic: '0',
      spentAtomic: '0',
      records: [],
    },
  });
  const budget = new X402Budget({
    read: async () => saved,
    write: async (value) => {
      saved = value;
    },
  });
  const client = devnetClient(budget);
  const frame = {};
  let started = 0;
  const handle = createX402Handlers(
    client,
    budget,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    {
      start: async () => {
        started++;
        throw new Error('synthetic startup failure');
      },
    },
  );
  const result = await handle({ sender: frame, senderFrame: frame }, [
    { action: X402_ACTION.STATUS },
  ]);
  assert.match(result.error ?? '', /Spending status needs review/);
  assert.equal(started, 0);
});
