import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_SELECTION_CODES } from '@gyblos/buyer/constants';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import {
  pinnedSelection,
  type PinnedConfirmation,
} from '@gyblos/buyer/pinned-selection';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  UnsentSellerBusyError,
  type BuyerRouteSelection,
} from '@gyblos/node/buyer-routing';
import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

const POLICY: BuyerRouteSelection = {
  priceCeilings: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
};

function noOffer() {
  return new FreeSelectionFailure({
    ok: false,
    code: BUYER_SELECTION_CODES.NO_OFFER,
  });
}

function probes(blocker: typeof SESSION_CODES.CLOSED | null) {
  const calls: string[] = [];
  const confirm: PinnedConfirmation = async () => {
    calls.push('confirm');
    return { blocker, channelRemainingAtomic: null };
  };
  return {
    calls,
    confirm,
    refuse:
      () =>
      (error: unknown): never => {
        calls.push('refuse');
        throw error;
      },
  };
}

function selectFailing(failure: unknown) {
  return async () => Promise.reject(failure);
}

void test('a pinned seller whose channel closed is refused as closed after selection finds no offer', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '1000',
      selectFailing(noOffer()),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) =>
      error instanceof UnsentSellerChoiceError &&
      error.code === SESSION_CODES.CLOSED &&
      error.nodeId === 'node-a',
  );
  assert.deepEqual(probe.calls, ['confirm', 'refuse']);
});

void test('a pinned seller whose channel is still usable keeps the selection failure', async () => {
  const probe = probes(null);
  const failure = noOffer();
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '1000',
      selectFailing(failure),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(probe.calls, ['confirm', 'refuse']);
});

void test('a free request never reads the pinned channel', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const failure = noOffer();
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '0',
      selectFailing(failure),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(probe.calls, ['refuse']);
});

void test('an unpinned request never reads a pinned channel', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const failure = noOffer();
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      undefined,
      '1000',
      selectFailing(failure),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(probe.calls, ['refuse']);
});

void test('a selection that succeeds returns the winner without reading the channel', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const winner = await pinnedSelection(
    probe.confirm,
    'node-a',
    '1000',
    async () => 'winner',
    probe.refuse,
  )(new Set(), new AbortController().signal, POLICY);
  assert.equal(winner, 'winner');
  assert.deepEqual(probe.calls, []);
});

void test('a busy seller that routing will retry is not reported unserved yet', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const busy = new UnsentSellerBusyError('node-a');
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '1000',
      selectFailing(busy),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === busy,
  );
  assert.deepEqual(probe.calls, []);
});

void test('a refusal outside the retired codes never reads the channel', async () => {
  const probe = probes(SESSION_CODES.CLOSED);
  const failure = new FreeSelectionFailure({
    ok: false,
    code: SELLER_SELECTION_CODES.NO_CANDIDATES,
  });
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '1000',
      selectFailing(failure),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(probe.calls, ['refuse']);
});

void test('a rejected pin keeps its code when the channel is not closed', async () => {
  const probe = probes(null);
  const failure = new FreeSelectionFailure({
    ok: false,
    code: SELLER_SELECTION_CODES.PINNED_REJECTED,
  });
  await assert.rejects(
    pinnedSelection(
      probe.confirm,
      'node-a',
      '1000',
      selectFailing(failure),
      probe.refuse,
    )(new Set(), new AbortController().signal, POLICY),
    (error: unknown) => error === failure,
  );
  assert.deepEqual(probe.calls, ['confirm', 'refuse']);
});
