import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { makeManager } from '@gyblos/buyer/session-manager';
import type { ChatTokenizer } from '@gyblos/protocol/engine';

void test('a token counter loaded before the first question is the one its channel opens with', async (t) => {
  const previous = process.env.GYBLOS_HOME;
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-prepared-meter-'));
  process.env.GYBLOS_HOME = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const meter = {
    input: () => 1,
    chat: () => 1,
    output: () => 1,
    count: () => 1,
    stablePrefix: () => 0,
  } as unknown as ChatTokenizer;
  const state: Parameters<typeof makeManager>[3] = {
    selections: new Map(),
    sending: new Map(),
  };
  const manager = makeManager(
    {
      prepared: {
        config: {
          discovery: undefined,
          sellers: [],
          request: { maxAtomic: '1000' },
        },
      },
      role: { rpcUrl: 'http://127.0.0.1:1' },
      endpoint: {},
      relayOnly: false,
      dependencies: {},
    } as unknown as Parameters<typeof makeManager>[0],
    { meter: async () => meter },
    {
      depositAtomic: '10000',
      lifetimeMs: 3600000,
      withdrawDelaySeconds: 900,
    } as unknown as Parameters<typeof makeManager>[2],
    state,
  );
  await manager.preparePaidChat();
  assert.equal(state.meter, meter);
});
