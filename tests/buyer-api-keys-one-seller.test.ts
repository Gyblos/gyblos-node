import assert from 'node:assert/strict';
import { test } from 'node:test';

import { executeApiKey } from '@gyblos/buyer/api-key-execution';
import { emptyUsdcApi, usdcApiKeyBadge } from '@gyblos/desktop/usdc-api-model';
import {
  createBuyerApiKeys,
  type ConfirmKeyCharge,
} from '@gyblos/node/buyer-api-keys';
import {
  BUYER_KEY_CHARGE,
  BUYER_KEY_CODES,
  parseBuyerApiKeysSnapshot,
} from '@gyblos/protocol/buyer-api-keys';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';

const scope = {
  network: 'synthetic-network',
  mint: '1'.repeat(32),
  payer: '2'.repeat(32),
};
const DOUBTFUL = 'b'.repeat(64);
const OTHER = 'c'.repeat(64);
const quote = (sellerNodeId: string, maxAtomic: string) => ({
  maxAtomic,
  requestId: `request-${sellerNodeId[0]}`,
  requestDigest: 'a'.repeat(64),
  sellerNodeId,
});

const answer = {
  text: 'synthetic',
  usage: { inputTokens: 1, outputTokens: 1 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};

async function killedDuringQuestion(
  confirmCharge?: ConfirmKeyCharge,
  maxAtomic = '60',
) {
  let saved: string | undefined;
  const files = {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
  const first = await createBuyerApiKeys({ files, scope });
  const key = await first.create('Synthetic', '100');
  await first.operation(key.id).reserve(quote(DOUBTFUL, maxAtomic));
  await first.close();
  return {
    key,
    keys: await createBuyerApiKeys({ files, scope, confirmCharge }),
  };
}

void test('a reservation in doubt blocks only its own seller and stays counted against the limit', async (t) => {
  const { key, keys } = await killedDuringQuestion();
  t.after(() => keys.close());
  const operation = keys.operation(key.id);
  assert.equal(operation.ceiling('100'), '40');
  await assert.rejects(operation.reserve(quote(DOUBTFUL, '10')), {
    code: BUYER_KEY_CODES.REVIEW,
  });
  await assert.rejects(operation.reserve(quote(OTHER, '41')), {
    code: BUYER_KEY_CODES.LIMIT,
  });
  await operation.reserve(quote(OTHER, '40'));
  await operation.complete('15', BUYER_KEY_CHARGE.APPROVED);
  const [summary] = (await keys.snapshot()).keys;
  assert.equal(summary?.spentAtomic, '15');
  assert.equal(summary.reservedAtomic, '60');
});

void test('a new key can be created while an earlier reservation is in doubt', async (t) => {
  const { keys } = await killedDuringQuestion();
  t.after(() => keys.close());
  const { id } = await keys.create('Another tool', '100');
  const snapshot = parseBuyerApiKeysSnapshot(await keys.snapshot());
  assert.equal(snapshot.blocked, true);
  assert.equal(snapshot.stopped, undefined);
  assert.equal(snapshot.keys.at(-1)?.id, id);
  assert.equal(
    usdcApiKeyBadge({ ...emptyUsdcApi(), snapshot }, snapshot.keys.at(-1)!),
    'Active',
  );
});

void test('a question for another seller does not wait for the proof of the seller in doubt', async (t) => {
  let asked = 0;
  const { key, keys } = await killedDuringQuestion(async () => {
    asked++;
    return new Promise<never>(() => undefined);
  });
  t.after(() => keys.close());
  const run = executeApiKey(
    keys,
    key.id,
    AbortSignal.timeout(5000),
    async (_signal, operation) => {
      await operation?.reserve(quote(OTHER, '0'));
      return answer;
    },
  );
  assert.equal((await run).text, answer.text);
  assert.equal(asked, 1);
});

void test('a question for the seller in doubt waits for its proof and then runs', async (t) => {
  const { key, keys } = await killedDuringQuestion(async () => '25');
  t.after(() => keys.close());
  const operation = keys.operation(key.id);
  await operation.reserve(quote(DOUBTFUL, '75'));
  await operation.complete('5', BUYER_KEY_CHARGE.APPROVED);
  assert.equal((await keys.snapshot()).keys[0]?.spentAtomic, '30');
});

void test('only a reservation left by an earlier run may be proven free for lack of a record', async (t) => {
  const inherited: (boolean | undefined)[] = [];
  const { key, keys } = await killedDuringQuestion(
    async (_ref, _scope, _signal, earlier) => {
      inherited.push(earlier);
      return earlier ? '0' : undefined;
    },
  );
  t.after(() => keys.close());
  await keys.reconcileAbandoned();
  const operation = keys.operation(key.id);
  await operation.reserve(quote(DOUBTFUL, '10'));
  operation.abandon();
  await keys.reconcileAbandoned(true);
  assert.equal(inherited[0], true);
  assert.ok(inherited.length > 1);
  assert.ok(inherited.slice(1).every((earlier) => !earlier));
  assert.equal((await keys.snapshot()).keys[0]?.reservedAtomic, '10');
});

void test('a free question cut by a kill frees its seller without any proof', async (t) => {
  const { key, keys } = await killedDuringQuestion(async () => undefined, '0');
  t.after(() => keys.close());
  await keys.reconcileAbandoned();
  await keys.operation(key.id).reserve(quote(DOUBTFUL, '0'));
});

void test('two parts of the buyer that free the same unsent question at once free it once and see no payment in doubt', async (t) => {
  const written: (() => void)[] = [];
  let slow = false;
  const keys = await createBuyerApiKeys({
    files: {
      read: async () => undefined,
      write: async () => {
        if (slow) await new Promise<void>((resolve) => written.push(resolve));
      },
    },
    scope,
  });
  t.after(() => keys.close());
  const { id } = await keys.create('Synthetic', '100');
  const question = keys.operation(id);
  await question.reserve(quote(OTHER, '60'));
  slow = true;
  const both = Promise.all([
    question.releaseUnsent(),
    question.releaseUnsent(),
  ]);
  await t.waitFor(() => assert.equal(written.length, 1));
  slow = false;
  written[0]!();
  await both;
  assert.equal(question.reserved(), false);
  await question.reserve(quote(OTHER, '100'));
  await question.releaseUnsent();
  await assert.rejects(question.releaseUnsent(), {
    code: BUYER_KEY_CODES.REVIEW,
  });
  assert.equal((await keys.snapshot()).keys[0]?.reservedAtomic, '0');
});
