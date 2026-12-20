import assert from 'node:assert/strict';
import test from 'node:test';

import { getBase58Decoder, signature, type Signature } from '@solana/kit';

import { createUptoChannelHistory, UPTO_ERROR_CODES } from '../src/index';

const valid = signature(getBase58Decoder().decode(new Uint8Array(64).fill(7)));
const channel = 'Chan111111111111111111111111111111111111111';

function history(batch: { signature: Signature; err: unknown }[]) {
  const unexpected = () =>
    assert.fail('Only the signature list should be read');
  return createUptoChannelHistory({
    getSignaturesForAddress: () => ({ send: async () => batch }),
    getEpochInfo: unexpected,
    minimumLedgerSlot: unexpected,
    getFirstAvailableBlock: unexpected,
    getAccountInfo: unexpected,
  });
}

void test('history cannot silently discard a signature without explicit status', async () => {
  const row = { signature: valid, err: null };
  Reflect.deleteProperty(row, 'err');
  await assert.rejects(history([row]).signatures(channel), {
    code: UPTO_ERROR_CODES.UNAVAILABLE,
  });
});

for (const variant of ['missing', 'invalid', 'coerced checkpoint']) {
  void test(`history rejects a signature that is ${variant}`, async () => {
    const row = { signature: valid, err: null };
    if (variant === 'missing') Reflect.deleteProperty(row, 'signature');
    else
      Reflect.set(
        row,
        'signature',
        variant === 'invalid' ? 'invalid' : [valid],
      );
    await assert.rejects(history([row]).signatures(channel, undefined, valid), {
      code: UPTO_ERROR_CODES.UNAVAILABLE,
    });
  });
}

void test('a malformed signature list is not empty history', async () => {
  const response = { batch: [{ signature: valid, err: null }] };
  Reflect.set(response, 'batch', '');
  await assert.rejects(history(response.batch).signatures(channel), {
    code: UPTO_ERROR_CODES.UNAVAILABLE,
  });
});
