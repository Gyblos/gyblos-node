import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CACHE_USAGE_OPTION,
  ENGINE_DONE_REASONS,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  createSessionBlockVerifier,
  decodeSessionBlock,
  encodeSessionBlock,
  parseSessionBlock,
  sealSessionCheckpoint,
  SESSION_BLOCK_KINDS,
  sessionBlockDigest,
} from '@gyblos/protocol/session-blocks';

import { BLOCK_TEXT, blockProduct } from './support/batch-block-product';
import { blockTransportFixture } from './support/batch-block-transport';
import { binding, block } from './support/session-blocks';

const usage = { ...block.usage, cachedInputTokens: 1 };
const final = {
  ...block,
  usage,
  terminal: { text: block.text, usage, finishReason: ENGINE_DONE_REASONS.STOP },
  salt: 'ab'.repeat(32),
};

void test('a sealed checkpoint binds the cache count into its canonical digest and reveal', async () => {
  const digest =
    '05dd1f55c024fdcb4fe158bccdc49003f43ef2dd9100c6bdd83c73682decd4c1';
  assert.equal(await sessionBlockDigest(final), digest);
  assert.deepEqual(decodeSessionBlock(encodeSessionBlock(final)), final);
  const sealed = await sealSessionCheckpoint(final);
  assert.equal(sealed.blockDigest, digest);
  assert.deepEqual(sealed.usage, usage);
  assert.deepEqual(decodeSessionBlock(encodeSessionBlock(sealed)), sealed);
  for (const cachedInputTokens of [-1, 1.5, 3, '1', null, undefined])
    assert.throws(() =>
      parseSessionBlock({ ...sealed, usage: { ...usage, cachedInputTokens } }),
    );
  assert.throws(() => parseSessionBlock({ ...block, usage }));
  assert.throws(() => parseSessionBlock({ ...final, usage: block.usage }));
  assert.throws(() =>
    parseSessionBlock({
      ...final,
      terminal: { ...final.terminal, usage: block.usage },
    }),
  );
});

function verifierWithMissingCount(onReveal: boolean) {
  const unpriced = async () => ({
    ...block.usage,
    chargedAtomic: block.bill.chargedAtomic,
  });
  return createSessionBlockVerifier({
    binding,
    request: block.bill,
    baseAtomic: '5',
    depositAtomic: '25',
    maxTokens: 10,
    blockTargetTokens: 4,
    claim: onReveal
      ? async () => ({ ...usage, chargedAtomic: block.bill.chargedAtomic })
      : unpriced,
    verify: unpriced,
  });
}

void test('a verifier that omitted the cache count refuses the claim even at an equal total', async () => {
  const verifier = verifierWithMissingCount(false);
  await assert.rejects(
    verifier.acceptSealed(await sealSessionCheckpoint(final)),
    { code: SESSION_CODES.BINDING },
  );
});

void test('a recount without the agreed cache count rejects the reveal even at an equal total', async () => {
  const verifier = verifierWithMissingCount(true);
  const sealed = await sealSessionCheckpoint(final);
  await verifier.acceptSealed(sealed);
  verifier.acknowledge({
    ...binding,
    kind: SESSION_BLOCK_KINDS.ACK,
    blockDigest: sealed.blockDigest,
    cumulativeAtomic: sealed.bill.cumulativeAtomic,
  });
  await assert.rejects(verifier.reveal(final), {
    code: SESSION_CODES.UNVERIFIED,
  });
});

void test('an unsolicited zero cache count is refused before approving a sealed block', async (t) => {
  const f = await blockTransportFixture(t, 1);
  f.mutate((value) => {
    assert.ok(value.terminal);
    const usage = { ...value.usage, cachedInputTokens: 0 };
    return { ...value, usage, terminal: { ...value.terminal, usage } };
  });
  await assert.rejects(f.execute(), { code: SESSION_CODES.BINDING });
  assert.deepEqual(f.events, []);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
});

const options = [CACHE_USAGE_OPTION];
const prices = {
  inputAtomicPerMtok: '8000000',
  outputAtomicPerMtok: '8000000',
};

for (const [cachedInputTokens, rate, expected] of [
  [1, '1000000', ['18', '42', '73']],
  [2, '1000000', ['18', '42', '66']],
  [0, '1000000', ['18', '42', '80']],
  [undefined, '1000000', ['18', '42', '80']],
  [2, '0', ['16', '40', '64']],
] as const) {
  void test(`blocks approve the lower bound then the sealed cost for ${String(cachedInputTokens)} cached tokens at ${rate}`, async (t) => {
    const f = await blockProduct();
    t.after(f.close);
    const charges: string[] = [];
    const approve = f.f.buyer.approveBlock.bind(f.f.buyer);
    t.mock.method(
      f.f.buyer,
      'approveBlock',
      async (...args: Parameters<typeof approve>) => {
        const [intent] = args;
        assert.equal(Object.hasOwn(intent.usage, 'cachedInputTokens'), false);
        charges.push(intent.bill.chargedAtomic);
        return approve(...args);
      },
    );
    f.offers.generate(async (input) => {
      for (const text of BLOCK_TEXT) await input.onText?.(text);
      return {
        text: BLOCK_TEXT,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 2,
          outputTokens: BLOCK_TEXT.length,
          ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
    const result = await f.buyer.execute(
      await f.offers.quote(1, {
        prices: { ...prices, cachedInputAtomicPerMtok: rate },
        options,
      }),
      f.offers.input,
    );
    assert.equal(result.usage.cachedInputTokens, cachedInputTokens);
    assert.deepEqual(charges, expected);
    assert.equal(f.f.buyer.snapshot().cumulativeAtomic, expected[2]);
    assert.equal(f.f.seller().snapshot().cumulativeAtomic, expected[2]);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.offers.generations(), 1);
  });
}

for (const [negotiated, reads] of [
  [true, 1],
  [false, 1],
  [false, 0],
] as const) {
  void test(`${reads} sealed cache reads keep the input price without a cache rate (negotiated: ${negotiated})`, async (t) => {
    const f = await blockProduct();
    t.after(f.close);
    f.offers.generate(async (input) => {
      for (const text of BLOCK_TEXT) await input.onText?.(text);
      input.onCachedInput?.(reads);
      return {
        text: BLOCK_TEXT,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: 2,
          outputTokens: BLOCK_TEXT.length,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
    const result = await f.buyer.execute(
      await f.offers.quote(1, negotiated ? { options } : {}),
      f.offers.input,
    );
    assert.deepEqual(result.usage, {
      inputTokens: 2,
      outputTokens: BLOCK_TEXT.length,
      ...(negotiated && { cachedInputTokens: reads }),
    });
    for (const side of [f.f.buyer, f.f.seller()])
      assert.equal(side.snapshot().cumulativeAtomic, '80');
  });
}
for (const [cachedInputAtomicPerMtok, outputAtomicPerMtok, charged] of [
  ['1000000', '8000000', '18'],
  ['0', '0', '0'],
] as const) {
  void test(`an engine failure before sealing settles only the ${charged} atom verified prefix`, async (t) => {
    const f = await blockProduct();
    t.after(f.close);
    f.offers.generate(async (input) => {
      await input.onText?.('aa ');
      throw new Error('Synthetic interruption');
    });
    const quote = await f.offers.quote(1, {
      options,
      prices: { ...prices, cachedInputAtomicPerMtok, outputAtomicPerMtok },
    });
    await assert.rejects(f.buyer.execute(quote, f.offers.input), {
      code: PAID_EXECUTION_CODES.ENGINE,
    });
    await f.buyer.settled();
    await f.wire.settled();
    assert.equal(await f.buyer.recoverApproval(), true);
    assert.equal((await f.buyer.reconcile())?.chargedAtomic, charged);
    assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
    assert.equal(f.offers.generations(), 1);
  });
}
