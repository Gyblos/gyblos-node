import assert from 'node:assert/strict';
import test from 'node:test';

import { getBase58Decoder, signature } from '@solana/kit';

import { createUptoChannelHistory, UPTO_ERROR_CODES } from '../src/index';

void test('history cannot silently discard a signature without explicit status', async () => {
  const row = {
    signature: signature(getBase58Decoder().decode(new Uint8Array(64).fill(7))),
    err: null,
  };
  Reflect.deleteProperty(row, 'err');
  const unexpected = () =>
    assert.fail('Only the signature list should be read');
  const history = createUptoChannelHistory({
    getSignaturesForAddress: () => ({ send: async () => [row] }),
    getEpochInfo: unexpected,
    minimumLedgerSlot: unexpected,
    getFirstAvailableBlock: unexpected,
    getAccountInfo: unexpected,
  });
  await assert.rejects(
    history.signatures('Chan111111111111111111111111111111111111111'),
    { code: UPTO_ERROR_CODES.UNAVAILABLE },
  );
});
