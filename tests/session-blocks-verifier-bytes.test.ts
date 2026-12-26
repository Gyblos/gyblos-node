import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FREE_EXECUTION } from '@gyblos/protocol/constants';
import {
  createSessionBlockVerifier,
  SESSION_BLOCK_KINDS,
} from '@gyblos/protocol/session-blocks';

import { binding, block } from './support/session-blocks';

function verifier(maxTokens = 10) {
  return createSessionBlockVerifier({
    binding,
    request: block.bill,
    baseAtomic: '5',
    depositAtomic: '25',
    maxTokens,
    blockTargetTokens: 4,
    verify: async (text) => ({
      inputTokens: 2,
      outputTokens: text.length,
      chargedAtomic: String(2 + text.length),
    }),
    claim: async (usage) => ({
      inputTokens: 2,
      outputTokens: usage.outputTokens,
      chargedAtomic: String(2 + usage.outputTokens),
    }),
  });
}
function ack(digest: string, index = 0, total = '8') {
  return {
    ...binding,
    index,
    kind: SESSION_BLOCK_KINDS.ACK,
    blockDigest: digest,
    cumulativeAtomic: total,
  };
}
const unusedClaim = async () => assert.fail('unexpected sealed claim');

void test('block byte accounting never re-encodes the accumulated raw output', async () => {
  const encoded: string[] = [];
  const NativeEncoder = globalThis.TextEncoder;
  class MeasuredEncoder extends NativeEncoder {
    override encode(input?: string) {
      if (typeof input === 'string') encoded.push(input);
      return super.encode(input);
    }
  }
  globalThis.TextEncoder = MeasuredEncoder;
  try {
    const firstText = 'a'.repeat(8);
    const secondText = 'b'.repeat(4);
    const v = verifier(20);
    const first = await v.accept({
      ...block,
      text: firstText,
      usage: { inputTokens: 2, outputTokens: 8 },
      bill: { ...block.bill, chargedAtomic: '10', cumulativeAtomic: '15' },
    });
    v.acknowledge(ack(first.digest, 0, '15'));
    encoded.length = 0;
    await v.accept({
      ...block,
      index: 1,
      text: secondText,
      usage: { inputTokens: 2, outputTokens: 12 },
      bill: { ...block.bill, chargedAtomic: '14', cumulativeAtomic: '19' },
    });
    assert.equal(encoded.includes(firstText + secondText), false);
  } finally {
    globalThis.TextEncoder = NativeEncoder;
  }
});

void test('multibyte output keeps the exact cumulative UTF-8 boundary', async () => {
  const firstText = 'a'.repeat(FREE_EXECUTION.outputBytes - 4);
  const secondText = '🙂';
  let output = 0;
  const make = () =>
    createSessionBlockVerifier({
      binding,
      request: block.bill,
      baseAtomic: '5',
      depositAtomic: '25',
      claim: unusedClaim,
      maxTokens: 10,
      blockTargetTokens: 4,
      verify: async () => ({
        inputTokens: 2,
        outputTokens: ++output,
        chargedAtomic: String(2 + output),
      }),
    });
  const v = make();
  const first = await v.accept({
    ...block,
    text: firstText,
    usage: { inputTokens: 2, outputTokens: 1 },
    bill: { ...block.bill, chargedAtomic: '3', cumulativeAtomic: '8' },
  });
  v.acknowledge(ack(first.digest));
  await v.accept({
    ...block,
    index: 1,
    text: secondText,
    usage: { inputTokens: 2, outputTokens: 2 },
    bill: { ...block.bill, chargedAtomic: '4', cumulativeAtomic: '9' },
  });
});
