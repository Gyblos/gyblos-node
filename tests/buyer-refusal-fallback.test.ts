import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as retiring from '@gyblos/buyer/session-retirement';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import {
  SESSION_CODES,
  UnsentChannelCountError,
  UnsentChannelLimitError,
} from '@gyblos/protocol/payment-session';

import { market, none, POOL, run } from './support/session-retirement';

const REFUSALS = [
  [
    'an exhausted channel under ask or stop',
    () => new UnsentSellerChoiceError(SESSION_CODES.REPLACEMENT_REQUIRED, 'A'),
  ],
  [
    'a wallet balance short of a deposit',
    () =>
      new InsufficientWalletBalanceError({
        required_atomic: '1000000',
        balance_atomic: '1',
        network: 'network',
        mint: 'mint',
        deposit_address: 'buyer',
      }),
  ],
  ['the continue limit', () => new UnsentChannelLimitError('A')],
  ['the open-channel cap', () => new UnsentChannelCountError('A')],
] as const;

function refusing(
  ports: Awaited<ReturnType<typeof market>>['ports'],
  refusal: () => Error,
) {
  return {
    ...ports,
    paid: async (...args: Parameters<typeof ports.paid>) => {
      const result = await ports.paid(...args);
      if (result === 'A') throw refusal();
      return result;
    },
  };
}

for (const [reason, refusal] of REFUSALS) {
  void test(`an unpinned request refused for ${reason} moves to a seller with a usable open channel`, async () => {
    const { ports, paid } = await market(['A', 'B', 'C'], { refused: [] });
    const routed = retiring
      .refusals({}, POOL, async () => ['C'], none)
      .route(refusing(ports, refusal));
    assert.equal((await run(routed))?.result, 'C');
    assert.deepEqual(paid, ['A', 'C']);
  });

  void test(`a refusal for ${reason} stands when no other seller holds a usable channel`, async () => {
    const { ports, paid } = await market(['A', 'B'], { refused: [] });
    const routed = retiring
      .refusals({}, POOL, async () => [], none)
      .route(refusing(ports, refusal));
    await assert.rejects(run(routed), (error) => error instanceof Error);
    assert.deepEqual(paid, ['A']);
  });

  void test(`a pinned request refused for ${reason} keeps refusing`, async () => {
    const { ports, paid } = await market(['A', 'C'], { refused: [] });
    const routed = retiring
      .refusals({}, { session: {} }, async () => ['C'], none)
      .route(refusing(ports, refusal));
    await assert.rejects(run(routed, 'A'), (error) => error instanceof Error);
    assert.deepEqual(paid, ['A']);
  });
}
