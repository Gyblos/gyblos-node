import assert from 'node:assert/strict';
import test from 'node:test';

import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import { sessionSelection } from '@gyblos/buyer/session-startup-ports';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { memoryEndpoint } from './support/memory-endpoint';
import { question, refusal } from './support/option-question';
import { listing, renewalRig } from './support/renewal-rig';

void test('a free seller known only from the index is found again after it refuses an option', async (t) => {
  const { run, home, config } = await renewalRig(
    t,
    () => [],
    (found) => ({
      ...found,
      sellers: [],
      identity: { rpcUrl: 'https://rpc.test' },
      discovery: { ...found.discovery!, open: true, paidAuto: true },
    }),
    true,
  );
  const page = listing(run);
  t.mock.method(globalThis, 'fetch', async () => page());
  const now = run.context.now();
  t.mock.method(Date, 'now', () => now);
  const { buyer } = run.request.params;
  const request = { ...config.request, maxAtomic: '1000' };
  const context = {
    prepared: {
      config: { ...config, request },
      identity: { verify: async () => ({ ok: true }) },
      discovery: home.state,
      stats: { rows: new Map(), save: async () => {} },
    },
    endpoint: memoryEndpoint(run),
    relayOnly: false,
    dependencies: {},
    role: { role: P2P_ROLES.BUYER, buyer },
  } as unknown as Parameters<typeof sessionSelection>[0];
  const retries = delegatedFreeResends(false);
  const select = sessionSelection(
    context,
    {},
    buyer,
    () => retries.request(request),
    { messages: question(false).messages, maxTokens: request.maxTokens },
    undefined,
    async () => undefined,
  );
  const { nodeId } = run.catalog;
  const { priceCeilings } = request;
  const signal = AbortSignal.timeout(10_000);
  const first = await select(new Set(), signal, { priceCeilings });
  assert.equal(first.nodeId, nodeId);
  retries.onRefused?.(refusal(), nodeId);
  const again = await select(new Set(), signal, {
    pinnedNodeId: nodeId,
    priceCeilings: first.quote.offer.prices,
  });
  assert.equal(again.nodeId, nodeId);
});
