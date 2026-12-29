import assert from 'node:assert/strict';
import test from 'node:test';

import {
  InsufficientWalletBalanceError,
  UnsentBalanceFreeingError,
} from '@gyblos/node/buyer-paid-error';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import {
  FREE_EXECUTION_CODES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { askWithFree, FREE, REFUSALS } from './support/free-fallback';

const [, [, shortWallet]] = REFUSALS;
const { HIGH } = REASONING_LEVELS;
const HOLDERS = [undefined, 'idle'] as const;
const freeing = (error: unknown) => error instanceof UnsentBalanceFreeingError;
const seenBy = () => ({ paid: 0, pauses: 0, quotes: 0, held: 0 });

for (const holder of HOLDERS) {
  const beside = holder ? 'next to another open channel' : 'the only channel';

  void test(`the deposit of a stopped seller (${beside}) pays a question with a level without waiting for a free seller`, async () => {
    const seen = seenBy();
    const asked = { stopped: 'closes', holder, busy: 'F', busyFor: 5 } as const;
    assert.equal(await askWithFree(shortWallet, HIGH, asked, seen), 'A');
    assert.equal(seen.pauses, 0);
  });

  void test(`a free seller answers a question with a level when a stopped seller (${beside}) keeps the deposit`, async () => {
    assert.equal(
      await askWithFree(shortWallet, HIGH, { stopped: 'stays', holder }),
      'F',
    );
  });

  void test(`a deposit still being freed (${beside}) stays the answer when no free seller takes the question at once`, async () => {
    const stays = { stopped: 'stays', holder } as const;
    for (const free of [
      { free: false },
      { busy: 'F', busyFor: 5 },
      { limitedFor: 5 },
      { passes: true },
    ]) {
      const seen = seenBy();
      await assert.rejects(
        askWithFree(shortWallet, HIGH, { ...stays, ...free }, seen),
        freeing,
      );
      assert.equal(seen.pauses, 0);
    }
  });
}

void test('a free seller answers when the chosen seller gives no new quote, or a dearer one, for the deposit of a stopped seller', async () => {
  const dearer = { ...FREE, outputAtomicPerMtok: '900000000' };
  for (const [requoted, refused] of [
    ['gone', InsufficientWalletBalanceError],
    [{ maxAtomic: '900000000' }, InsufficientWalletBalanceError],
    [{ prices: dearer }, UnsentSellerChoiceError],
  ] as const) {
    const asked = { stopped: 'closes', holder: 'idle', requoted } as const;
    assert.equal(await askWithFree(shortWallet, HIGH, asked), 'F');
    await assert.rejects(
      askWithFree(shortWallet, HIGH, { ...asked, free: false }),
      (error: unknown) =>
        error instanceof refused &&
        (!(error instanceof UnsentSellerChoiceError) ||
          error.code === SESSION_CODES.PRICE_CHANGED),
    );
  }
});

void test('a free seller answers while the other seller with an open channel is busy', async () => {
  const seen = seenBy();
  assert.equal(
    await askWithFree(
      shortWallet,
      HIGH,
      { stopped: 'stays', holder: 'busy' },
      seen,
    ),
    'F',
  );
  assert.equal(seen.pauses, 0);
});

void test('a question that a free seller received is not reported as never sent while a deposit is being freed', async () => {
  const { BUSY, TIMEOUT } = FREE_EXECUTION_CODES;
  for (const [kept, code] of [
    ['busy', BUSY],
    ['dropped', TIMEOUT],
  ] as const)
    await assert.rejects(
      askWithFree(shortWallet, HIGH, { stopped: 'stays', kept }),
      (error: unknown) =>
        error instanceof FreeClientError && error.sent && error.code === code,
    );
});

void test('a free seller answers when no deposit can help or the freed one is not enough', async () => {
  for (const asked of [
    { holder: 'idle' },
    { holder: 'idle', stopped: 'small' },
    { stopped: 'small' },
    { holder: 'idle', stopped: 'closes', requoted: 'gone', wait: true },
  ] as const)
    assert.equal(await askWithFree(shortWallet, HIGH, asked), 'F');
});

void test('a busy free seller does not hold a question that another seller with an open channel can take first', async () => {
  for (const stopped of [undefined, 'stays'] as const) {
    const seen = seenBy();
    const asked = { stopped, holder: 'soon', busy: 'F', busyFor: 5 } as const;
    assert.equal(await askWithFree(shortWallet, HIGH, asked, seen), 'D');
    assert.equal(seen.pauses, 0);
  }
});

void test('a free seller answers when a channel or a limit refuses, because the deposit of a stopped seller cannot help', async () => {
  for (const [reason, refusal] of REFUSALS)
    assert.equal(
      await askWithFree(refusal, HIGH, { stopped: 'stays', holder: 'idle' }),
      'F',
      reason,
    );
});

void test('a deposit still being freed for a fixed seller is not answered by a free one', async () => {
  for (const softPin of [false, true])
    await assert.rejects(
      askWithFree(shortWallet, HIGH, {
        stopped: 'stays',
        pinnedNodeId: 'A',
        softPin,
      }),
      freeing,
    );
});

void test('a free seller answers a question with a level before an ordinary idle channel closes', async () => {
  const idle = { holder: 'idle', closesIdle: true } as const;
  for (const [asked, nodeId, paid] of [
    [idle, 'F', 1],
    [{ ...idle, busy: 'F', busyFor: 3 }, 'F', 1],
    [{ ...idle, free: false }, 'A', 2],
    [{ ...idle, stopped: 'closes' }, 'A', 2],
  ] as const) {
    const seen = seenBy();
    assert.equal(await askWithFree(shortWallet, HIGH, asked, seen), nodeId);
    assert.equal(seen.paid, paid);
  }
});
