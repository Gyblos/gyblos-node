import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';

import { EndpointId } from '@number0/iroh';

import { makeManager, type SessionState } from '@gyblos/buyer/session-manager';
import {
  MODEL_IDS,
  P2P_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';

import { multisellerLoopback } from './support/multiseller-session';

const nodeId = () => {
  const key = generateKeyPairSync('ed25519').publicKey.export({
    format: 'jwk',
  });
  assert.ok(key.x);
  return EndpointId.fromBytes([...Buffer.from(key.x, 'base64url')]).toString();
};

void test('a token counter loaded before the first question is the one its channel opens with', async (t) => {
  const f = await multisellerLoopback(undefined, undefined, undefined, {
    buyerNodeId: nodeId(),
    sellers: [nodeId(), nodeId()],
  });
  t.after(f.close);
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = join(f.a.root, 'multi');
  t.after(() => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
  });
  const quote = await f.offers[0]!.quote(1);
  const quoteModel = quote.offer.selection.modelId;
  const seller = {
    nodeId: f.a.terms.sellerNodeId,
    owner: f.a.terms.owner,
    relayUrl: null,
    directAddresses: [],
  };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const context = {
    prepared: {
      config: {
        sellers: [seller],
        request: {
          selection: {
            ...quote.offer.selection,
            modelId: MODEL_IDS.QWEN3_6_35B_A3B,
          },
          maxAtomic: '1000',
          maxTokens: 10,
          reasoning: REASONING_LEVELS.OFF,
          lowestReasoning: null,
          network: f.a.terms.network,
          asset: f.a.terms.mint,
          priceCeilings: {
            inputAtomicPerMtok: '9000000',
            outputAtomicPerMtok: '9000000',
          },
        },
      },
    },
    role: {
      role: P2P_ROLES.BUYER,
      buyer: f.a.terms.buyer,
      mint: f.a.terms.mint,
      rpcUrl: 'http://127.0.0.1:1',
    },
    endpoint: f.options.endpoint,
    relayOnly: false,
    dependencies: {},
    diagnostics: () => {},
  } as unknown as Parameters<typeof makeManager>[0];
  const loads: string[] = [];
  t.mock.method(Date, 'now', () => f.a.now());
  const manager = makeManager(
    context,
    {
      pool: async () => f.options.pool(),
      meter: async (modelId: string) => {
        loads.push(modelId);
        if (modelId !== quoteModel)
          throw new Error(
            'loaded the configured model instead of the quote model',
          );
        return f.options.meter;
      },
      channelClock: f.a.now,
    } as unknown as Parameters<typeof makeManager>[1],
    f.options.policy,
    state,
  );
  t.after(() => manager.close());
  await manager.preparePaidChat(quoteModel);
  state.selections.set(quote.offer.requestId, {
    nodeId: quote.offer.nodeId,
    quote,
    seller,
  } as unknown as Parameters<SessionState['selections']['set']>[1]);
  assert.equal(await manager.prepare(quote, AbortSignal.timeout(3000)), true);
  assert.deepEqual(loads, [quoteModel]);
  assert.equal(f.prepared(), 1);
});
