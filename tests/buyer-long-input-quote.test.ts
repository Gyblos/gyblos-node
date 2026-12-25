import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { SellerRefusal } from '@gyblos/buyer/control';
import { createLongAnswerRefusals } from '@gyblos/buyer/long-answer';
import {
  selectVerifiedBuyerQuote,
  type VerifiedSelectionDependencies,
} from '@gyblos/buyer/selection';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import { questionBoundFor } from '@gyblos/buyer/session-requirements';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';
import { CONTROL_CODES, CONTROL_DOMAINS } from '@gyblos/protocol/constants';
import {
  controlRequestDigest,
  parseControlQuery,
} from '@gyblos/protocol/control-requests';
import { signingBytes } from '@gyblos/protocol/signing';

import { selectionFixture } from './support/buyer-selection';
import { olderSeller } from './support/older-seller';

const LISTED = {
  contextTokens: 262_144,
  inputAtomicPerMtok: '290000',
  outputAtomicPerMtok: '1450000',
};
const LONGEST: number = BATCH_CHANNEL.maxOutputTokens;
const STANDARD: number = BATCH_CHANNEL.standardOutputTokens;
type Asked = { seller: string; longInput?: true; inputTokens?: number };

async function buyerOf(
  t: TestContext,
  older: boolean[],
  busy?: 'free' | 'paid',
) {
  const runs = await Promise.all(
    older.map((old) =>
      selectionFixture(
        false,
        undefined,
        old ? olderSeller() : undefined,
        LISTED,
      ),
    ),
  );
  if (busy) {
    const run = await selectionFixture(
      busy === 'free',
      undefined,
      undefined,
      LISTED,
    );
    run.client.requestOffer = () =>
      Promise.reject(new SellerRefusal(CONTROL_CODES.BUSY));
    runs.push(run);
  }
  t.after(() => Promise.all(runs.map((run) => run.wire.close())));
  const asked: Asked[] = [];
  const connected: string[] = [];
  const clients = new Map(
    runs.map(({ client, catalog }) => {
      const request = client.requestOffer.bind(client);
      client.requestOffer = async (...args) => {
        asked.push({ ...args[0], seller: catalog.nodeId });
        return request(...args);
      };
      return [catalog.nodeId, client] as const;
    }),
  );
  const first = runs[0]!;
  const failures: SellerFailure[] = [];
  const dependencies: VerifiedSelectionDependencies = {
    ...first.dependencies,
    connect: async ({ nodeId }) => {
      connected.push(nodeId);
      return clients.get(nodeId)!;
    },
    longRefusals: createLongAnswerRefusals(),
    onSellerFailure: (failure) => failures.push(failure),
  };
  const select = async ({
    long = true,
    maxTokens = STANDARD,
    pinned = false,
  } = {}) => {
    const refusedBy = new Set<string>();
    const result = await selectVerifiedBuyerQuote(
      {
        ...first.config,
        ...(pinned && { pinnedNodeId: first.catalog.nodeId }),
        sellers: runs.flatMap((run) => run.config.sellers),
        request: {
          ...first.config.request,
          maxTokens: STANDARD,
          maxAtomic: '1000000000',
          inputTokens: 90_112,
        },
        question: {
          maxTokens,
          inputTokens: () => Promise.resolve(90_000),
          ...(long && { longInput: { refusedBy } }),
        },
      },
      dependencies,
    );
    return { result, refusedBy };
  };
  return {
    asked,
    connected,
    failures,
    select,
    stats: dependencies.stats,
    nodeIds: runs.map((run) => run.catalog.nodeId),
  };
}

for (const maxTokens of [STANDARD, LONGEST])
  void test(`a long conversation asks for a seller that reads it (${maxTokens} tokens)`, async (t) => {
    const buyer = await buyerOf(t, [false]);
    const { result, refusedBy } = await buyer.select({ maxTokens });
    assert.ok(result.ok);
    assert.equal(result.winner.quote.offer.maxTokens, maxTokens);
    assert.deepEqual(
      buyer.asked.map(({ longInput }) => longInput),
      [true],
    );
    assert.equal(refusedBy.size, 0);
  });

void test('a conversation within 256 KiB sends the request an older seller already reads', async (t) => {
  const buyer = await buyerOf(t, [true]);
  const { result } = await buyer.select({ long: false });
  assert.ok(result.ok);
  assert.equal(Object.hasOwn(buyer.asked[0]!, 'longInput'), false);
});

for (const pinned of [false, true])
  void test(`an older seller is asked once for a long conversation and is not blamed (pinned: ${pinned})`, async (t) => {
    const buyer = await buyerOf(t, [true]);
    for (let question = 0; question < 2; question++) {
      const { result, refusedBy } = await buyer.select({
        pinned,
        maxTokens: LONGEST,
      });
      assert.equal(result.ok, false);
      assert.deepEqual([...refusedBy], buyer.nodeIds);
    }
    assert.equal(buyer.asked.length, 1);
    assert.deepEqual(buyer.failures, []);
    assert.equal(buyer.stats.get(buyer.nodeIds[0]!)?.failures ?? 0, 0);
    const { result } = await buyer.select({ long: false, pinned });
    assert.ok(result.ok);
  });

void test('a long conversation reaches the newer seller past several older ones', async (t) => {
  const buyer = await buyerOf(t, [true, true, true, true, false]);
  const { result } = await buyer.select();
  assert.ok(result.ok);
  assert.equal(result.winner.candidate.nodeId, buyer.nodeIds.at(-1));
  assert.deepEqual(buyer.failures, []);
});

for (const busy of ['free', 'paid'] as const)
  void test(`a ${busy} seller that is busy ${busy === 'free' ? 'does not hide' : 'hides'} that a conversation is too long`, async (t) => {
    const buyer = await buyerOf(t, [true], busy);
    const { result, refusedBy } = await buyer.select();
    assert.equal(result.ok, false);
    const [older, waited] = buyer.nodeIds;
    const free = busy === 'free';
    assert.deepEqual(refusedBy, new Set(free ? [older, waited] : [older]));
    assert.deepEqual(
      new Map(buyer.failures.map(({ nodeId, code }) => [nodeId, code])),
      new Map(free ? [] : [[waited, CONTROL_CODES.BUSY]]),
    );
  });

void test('a busy free seller is still busy for a question it can carry', async (t) => {
  const buyer = await buyerOf(t, [], 'free');
  const { result } = await buyer.select({ long: false });
  assert.equal(result.ok, false);
  assert.deepEqual(
    buyer.failures.map(({ code }) => code),
    [CONTROL_CODES.BUSY],
  );
});

void test('only a conversation an older seller cannot read is marked long', () => {
  const bound = questionBoundFor(() => Promise.reject(new Error()));
  const marked = (bytes: number) =>
    bound(
      {
        messages: [{ role: 'user', content: 'x'.repeat(bytes) }],
        maxTokens: 1,
      },
      'some-model',
    ).longInput !== undefined;
  assert.equal(marked(BATCH_CHANNEL.standardInputBytes), false);
  assert.equal(marked(BATCH_CHANNEL.standardInputBytes + 1), true);
});

void test('the long input field is only `true`, and its signed request bytes are pinned', async () => {
  const vector: {
    request: { params: object };
    requestDigest: string;
    requestSigningHex: string;
  } = JSON.parse(
    await readFile(
      new URL(
        import.meta
          .resolve('@gyblos/protocol/vectors/control-v2-long-input.json'),
      ),
      'utf8',
    ),
  );
  assert.deepEqual(parseControlQuery(vector.request), vector.request);
  assert.equal(
    await controlRequestDigest(vector.request),
    vector.requestDigest,
  );
  assert.equal(
    Buffer.from(signingBytes(CONTROL_DOMAINS.REQUEST, vector.request)).toString(
      'hex',
    ),
    vector.requestSigningHex,
  );
  for (const longInput of [false, 'true', 1, null])
    assert.throws(
      () =>
        parseControlQuery({
          ...vector.request,
          params: { ...vector.request.params, longInput },
        }),
      { code: CONTROL_CODES.INVALID },
    );
});
