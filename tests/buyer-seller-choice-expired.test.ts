import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { answeredSellers } from '@gyblos/buyer/known-sellers';
import { sessionSelection } from '@gyblos/buyer/session-startup-ports';
import { BUYER_SESSION_DEFAULT_POLICY } from '@gyblos/config/batch-session';
import type { BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { FREE_CHAT_ROLES, P2P_ROLES } from '@gyblos/protocol/constants';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { discoveryResponse } from './support/buyer-discovery';
import { memoryEndpoint } from './support/memory-endpoint';
import { listing, renewalRig } from './support/renewal-rig';

const WAITED_MS = 22_000;

async function chosenAfterWait(
  t: TestContext,
  change: Partial<BuyerSellerChoice> = {},
  leaves = false,
  transport?: 'https' | 'auto',
) {
  const rig = await renewalRig(t, () => []);
  const { catalog, context: seller, request } = rig.run;
  const { entry, nodeSigner } = rig.run;
  const httpsProof = transport
    ? await sellerHttpsProof(
        entry.presence,
        'https://chosen.example.com',
        nodeSigner,
      )
    : undefined;
  const page = transport
    ? () => discoveryResponse([{ ...entry, httpsProof }])
    : listing(rig.run);
  t.mock.method(globalThis, 'fetch', async () => page());
  t.mock.method(Date, 'now', seller.now);
  const { buyer, selection } = request.params;
  const ceilings = {
    inputAtomicPerMtok: '9000000',
    outputAtomicPerMtok: '9000000',
  };
  const config = {
    ...rig.config,
    ...(transport && {
      discovery: { ...rig.config.discovery, open: true, transport },
      sellers: [],
      identity: { rpcUrl: 'https://rpc.example.com' },
    }),
    session: { ...BUYER_SESSION_DEFAULT_POLICY, withdrawDelaySeconds: 900 },
  };
  const context = {
    prepared: {
      config,
      identity: { verify: async () => ({ ok: true }) },
      discovery: rig.home.state,
      stats: { rows: new Map(), save: async () => {} },
    },
    endpoint: memoryEndpoint(rig.run),
    relayOnly: false,
    dependencies: {},
    role: { role: P2P_ROLES.BUYER, buyer },
  } as unknown as Parameters<typeof sessionSelection>[0];
  const model = catalog.models[0]!;
  assert.ok('inputAtomicPerMtok' in model.pricing);
  const choice: BuyerSellerChoice = {
    ...selection,
    owner: catalog.owner,
    nodeId: catalog.nodeId,
    contextTokens: model.contextTokens,
    inputAtomicPerMtok: model.pricing.inputAtomicPerMtok,
    outputAtomicPerMtok: model.pricing.outputAtomicPerMtok,
    expiresAt: seller.now() - WAITED_MS,
    ...change,
  };
  const answers = answeredSellers(async () => [catalog.nodeId], seller.now);
  await answers.known(new Set([catalog.nodeId]));
  const offer = { owner: catalog.owner, nodeId: catalog.nodeId, selection };
  await answers
    .recording({ execute: async (_quote: { offer: typeof offer }) => {} })
    .execute({ offer });
  const known = async () => (await answers.known()).map(({ nodeId }) => nodeId);
  if (leaves)
    context.endpoint.connect = async () => {
      throw new Error('Synthetic unreachable seller');
    };
  const select = sessionSelection(
    context,
    { desktopChosenPrices: true },
    buyer,
    () => config.request,
    { messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hi' }], maxTokens: 5 },
    undefined,
    async () => undefined,
    choice,
    undefined,
    answers,
  );
  return {
    choice,
    known,
    winner: select(new Set(), AbortSignal.timeout(10_000), {
      priceCeilings: ceilings,
    }),
  };
}

void test('a chosen seller whose listing expired while the question waited is quoted again', async (t) => {
  const { choice, winner } = await chosenAfterWait(t);
  assert.equal((await winner).nodeId, choice.nodeId);
});

for (const mode of ['auto', 'https'] as const)
  void test(
    'a chosen HTTPS-only seller retains its verified origin without a relay in ' +
      mode,
    async (t) => {
      const { winner } = await chosenAfterWait(t, {}, false, mode);
      const result = await winner;
      assert.ok('seller' in result);
      const { seller } = result;
      assert.ok(seller && typeof seller === 'object');
      assert.partialDeepStrictEqual(seller, {
        httpsOrigin: 'https://chosen.example.com',
        relayUrl: null,
        directAddresses: [],
      });
      assert.ok(
        !('irohAvailable' in seller) || seller.irohAvailable === undefined,
      );
    },
  );

void test('a chosen seller that raised its price while the question waited is refused', async (t) => {
  const { winner } = await chosenAfterWait(t, { outputAtomicPerMtok: '1' });
  await assert.rejects(winner, { code: SESSION_CODES.PRICE_CHANGED });
});

void test('a chosen seller that changed its model while the question waited is refused', async (t) => {
  const { winner } = await chosenAfterWait(t, { contextTokens: 7 });
  await assert.rejects(winner, { code: SESSION_CODES.BINDING });
});

void test('a chosen seller that answered and then left is forgotten, one that answers is not', async (t) => {
  const kept = await chosenAfterWait(t);
  await kept.winner;
  assert.deepEqual(await kept.known(), [kept.choice.nodeId]);
  t.mock.restoreAll();
  const left = await chosenAfterWait(t, {}, true);
  assert.deepEqual(await left.known(), [left.choice.nodeId]);
  await assert.rejects(left.winner);
  assert.deepEqual(await left.known(), []);
});
