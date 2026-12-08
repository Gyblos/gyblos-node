import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  createSessionBlockVerifier,
  decodeSessionBlock,
  encodeSessionBlock,
  parseSessionBlock,
  sealSessionCheckpoint,
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockDigest,
} from '@gyblos/protocol/session-blocks';
import { TOOL_CALLS_DONE } from '@gyblos/protocol/tools';

import { binding, block } from './support/session-blocks';

const code = (expected: string) => (error: unknown) =>
  error instanceof BatchChannelError && error.code === expected;

const final = {
  ...block,
  text: 'ab',
  usage: { inputTokens: 2, outputTokens: 2 },
  bill: { ...block.bill, chargedAtomic: '4', cumulativeAtomic: '9' },
  terminal: {
    text: 'ab',
    usage: { inputTokens: 2, outputTokens: 2 },
    finishReason: ENGINE_DONE_REASONS.STOP,
  },
  salt: 'ab'.repeat(32),
};
const sealedOf = sealSessionCheckpoint;
function ack(digest: string, total = '9') {
  return {
    ...binding,
    kind: SESSION_BLOCK_KINDS.ACK,
    blockDigest: digest,
    cumulativeAtomic: total,
  };
}
function verifier(recount = (text: string) => text.length) {
  return createSessionBlockVerifier({
    binding,
    request: block.bill,
    baseAtomic: '5',
    depositAtomic: '25',
    maxTokens: 10,
    blockTargetTokens: 4,
    verify: async (text) => ({
      inputTokens: 2,
      outputTokens: recount(text),
      chargedAtomic: String(2 + recount(text)),
    }),
    claim: async (usage) => ({
      inputTokens: 2,
      outputTokens: usage.outputTokens,
      chargedAtomic: String(2 + usage.outputTokens),
    }),
  });
}

void test('session blocks are version 6 on their own ALPN', () => {
  assert.equal(SESSION_BLOCKS.version, 6);
  assert.equal(SESSION_BLOCKS.alpn, 'gyblos/session/6');
  assert.throws(
    () => parseSessionBlock({ ...block, version: 5 }),
    code(SESSION_CODES.INVALID),
  );
});

void test('a sealed final block carries its claim and digest but no content', async () => {
  const sealed = await sealedOf(final);
  assert.deepEqual(parseSessionBlock(sealed), sealed);
  assert.deepEqual(decodeSessionBlock(encodeSessionBlock(sealed)), sealed);
  assert.equal(sealed.blockDigest, await sessionBlockDigest(final));
  await assert.rejects(sealedOf(block), code(SESSION_CODES.INVALID));
  for (const extra of [{ text: 'ab' }, { terminal: final.terminal }])
    assert.throws(
      () => parseSessionBlock({ ...sealed, ...extra }),
      code(SESSION_CODES.INVALID),
    );
  assert.throws(
    () =>
      parseSessionBlock({
        ...sealed,
        bill: { ...sealed.bill, requestId: '33'.repeat(16) },
      }),
    code(SESSION_CODES.BINDING),
  );
});

void test('a reveal before the ACK of its sealed claim is refused', async () => {
  const v = verifier();
  const sealed = await sealedOf(final);
  const accepted = await v.acceptSealed(sealed);
  assert.equal(accepted.digest, sealed.blockDigest);
  await assert.rejects(v.reveal(final), code(SESSION_CODES.INVALID));
});

void test('an acknowledged sealed claim cannot finish or accept another block before its reveal', async () => {
  const v = verifier();
  const sealed = await sealedOf(final);
  await v.acceptSealed(sealed);
  v.acknowledge(ack(sealed.blockDigest));
  await assert.rejects(v.accept(block), code(SESSION_CODES.BUSY));
  await assert.rejects(v.acceptSealed(sealed), code(SESSION_CODES.BUSY));
  assert.throws(() => v.finish(), code(SESSION_CODES.INVALID));
});

for (const [name, value] of [
  ['an intermediate checkpoint', block],
  ['another index', { ...final, index: 1 }],
] satisfies Array<[string, object]>) {
  void test(`a reveal with ${name} is refused`, async () => {
    const v = verifier();
    const sealed = await sealedOf(final);
    await v.acceptSealed(sealed);
    v.acknowledge(ack(sealed.blockDigest));
    await assert.rejects(v.reveal(value));
    assert.throws(() => v.finish(), code(SESSION_CODES.INVALID));
  });
}

void test('a revealed final block ends the transcript', async () => {
  const v = verifier();
  const sealed = await sealedOf(final);
  await v.acceptSealed(sealed);
  v.acknowledge(ack(sealed.blockDigest));
  assert.deepEqual(await v.reveal(final), final);
  v.finish();
});

void test('a terminal checkpoint is refused unless it reveals a paid sealed claim', async () => {
  await assert.rejects(verifier().accept(final), code(SESSION_CODES.INVALID));
});

for (const [name, change] of [
  ['text', { text: 'ac', terminal: { ...final.terminal, text: 'ac' } }],
  [
    'tool calls',
    {
      terminal: {
        ...final.terminal,
        finishReason: TOOL_CALLS_DONE,
        toolCalls: [{ id: 'call_1', name: 'read', arguments: '{}' }],
      },
    },
  ],
] satisfies Array<[string, object]>) {
  void test(`a reveal with other ${name} than the paid digest is refused`, async () => {
    const v = verifier();
    const sealed = await sealedOf(final);
    await v.acceptSealed(sealed);
    v.acknowledge(ack(sealed.blockDigest));
    await assert.rejects(
      v.reveal({ ...final, ...change }),
      code(SESSION_CODES.BINDING),
    );
    assert.throws(() => v.finish(), code(SESSION_CODES.INVALID));
  });
}

void test('a reveal whose recount differs from the paid claim is unverified', async () => {
  const v = verifier((text) => text.length + 1);
  const sealed = await sealedOf(final);
  await v.acceptSealed(sealed);
  v.acknowledge(ack(sealed.blockDigest));
  await assert.rejects(v.reveal(final), code(SESSION_CODES.UNVERIFIED));
});

for (const [name, bill] of [
  ['request ceiling', { ...final.bill, maxAtomic: '21' }],
  ['price', { ...final.bill, chargedAtomic: '5', cumulativeAtomic: '10' }],
] satisfies Array<[string, typeof final.bill]>) {
  void test(`a first sealed claim with another ${name} is refused before approval`, async () => {
    const v = verifier();
    const sealed = await sealedOf({ ...final, bill });
    await assert.rejects(v.acceptSealed(sealed), code(SESSION_CODES.BINDING));
    await assert.rejects(v.acceptSealed(sealed), code(SESSION_CODES.BUSY));
  });
}

void test('the sealed digest hides the final block behind the seller salt', async () => {
  const other = { ...final, salt: 'cd'.repeat(32) };
  assert.notEqual(
    await sessionBlockDigest(final),
    await sessionBlockDigest(other),
  );
  for (const value of [
    { ...final, salt: null },
    { ...final, salt: 'ab'.repeat(16) },
    { ...block, salt: 'ab'.repeat(32) },
  ])
    assert.throws(() => parseSessionBlock(value), code(SESSION_CODES.INVALID));
});
