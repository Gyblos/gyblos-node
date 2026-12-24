import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { freeErrorView } from '@gyblos/buyer/chat-errors';
import {
  executeBuyerFree,
  FreeSelectionFailure,
} from '@gyblos/buyer/free-execution';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { freeSessionExecution } from '@gyblos/buyer/session-free';
import { noCandidateLeft } from '@gyblos/buyer/session-routing';
import { BUYER_ROUTING_DEFAULTS } from '@gyblos/config/buyer-routing';
import {
  BuyerRoutingError,
  parseBuyerRoutingPolicy,
} from '@gyblos/core/buyer-routing';
import {
  BUYER_ROUTING_CODES,
  SELLER_SELECTION_CODES,
} from '@gyblos/core/constants';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import { createBuyerRouter } from '@gyblos/node/buyer-routing';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { listing, renewalRig } from './support/renewal-rig';

const INPUT = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hello' }],
  maxTokens: 16,
};
const ANSWER = {
  text: 'answered',
  usage: { inputTokens: 1, outputTokens: 1 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};
const taken = () => new FreeClientError(FREE_EXECUTION_CODES.BUSY, true, true);
const unreached = () =>
  new FreeClientError(FREE_EXECUTION_CODES.INTERNAL, false);

async function freeSeller(
  t: TestContext,
  losses: number,
  partial = false,
  failure = taken,
) {
  const rig = await renewalRig(t, (run) => [listing(run)], undefined, true);
  const state = { executions: 0 };
  const dependencies = {
    ...rig.freeBuyer(),
    execute: async (
      _winner: unknown,
      _request: unknown,
      _signal: AbortSignal,
      onDelta?: (text: string) => Promise<void>,
    ) => {
      if (state.executions++ >= losses) return ANSWER;
      if (partial) await onDelta?.('Hel');
      throw failure();
    },
  };
  return { rig, state, dependencies };
}

async function throughRouter(
  t: TestContext,
  losses: number,
  {
    key = false,
    partial = false,
    then,
    failure,
  }: {
    key?: boolean;
    partial?: boolean;
    then?: Error;
    failure?: () => FreeClientError;
  } = {},
) {
  const { rig, state, dependencies } = await freeSeller(
    t,
    losses,
    partial,
    failure,
  );
  const router = createBuyerRouter({
    policy: parseBuyerRoutingPolicy(undefined),
    priceCeilings: rig.config.request.priceCeilings,
    unresolved: async () => false,
    noCandidates: noCandidateLeft,
    reference: async () => undefined,
    now: rig.run.context.now,
  });
  t.after(() => router.close());
  const renewal = listingRenewal(
    1,
    busyWait(parseBuyerRoutingPolicy(undefined), {
      pause: async (_ms, signal) => signal.throwIfAborted(),
    }),
  );
  const { network, asset } = rig.config.request;
  const keys = await createBuyerApiKeys({
    scope: { network, mint: asset, payer: '2'.repeat(32) },
    files: { read: async () => undefined, write: async () => {} },
  });
  const permission = key
    ? keys.operation((await keys.create('synthetic', '5000')).id)
    : undefined;
  const retries = delegatedFreeResends(false);
  const held: boolean[] = [];
  const free = freeSessionExecution(
    { dependencies },
    {},
    INPUT,
    permission,
    async () => {},
    () => {},
    retries,
    true,
  );
  const outcome = await router
    .execute(
      {
        select: (excluded, signal, route) => {
          if (then && state.executions > 0) throw then;
          if (permission) held.push(permission.reserved());
          return rig.select(renewal, { excluded, signal, route });
        },
        relist: renewal.turn,
        paid: async () => assert.fail('a free quote'),
        free,
      },
      AbortSignal.timeout(60_000),
    )
    .then(
      ({ result }) => result.text,
      (error: unknown) => retries.selectionError(error),
    );
  return { outcome, held, executions: state.executions };
}

void test('a free question whose place was taken after its price waits its turn', async (t) => {
  const { state, dependencies } = await freeSeller(t, 2);
  const answer = await executeBuyerFree(INPUT, dependencies);
  assert.equal(answer.text, ANSWER.text);
  assert.equal(state.executions, 3);
});

void test('a free question whose connection to its only seller fails before it is sent is sent again', async (t) => {
  const { state, dependencies } = await freeSeller(t, 2, false, unreached);
  const answer = await executeBuyerFree(INPUT, dependencies);
  assert.equal(answer.text, ANSWER.text);
  assert.equal(state.executions, 3);
});

void test('a seller whose connection for the question always fails is not asked without end', async (t) => {
  const { state, dependencies } = await freeSeller(
    t,
    Infinity,
    false,
    unreached,
  );
  const renewal = () =>
    listingRenewal(
      1,
      busyWait(parseBuyerRoutingPolicy(undefined), {
        pause: async (_ms, signal) => signal.throwIfAborted(),
      }),
    );
  const asked = executeBuyerFree(INPUT, { ...dependencies, renewal });
  await assert.rejects(asked, (error) => {
    const { status, neverSent } = freeErrorView(error);
    return status === 503 && neverSent;
  });
  assert.equal(state.executions, BUYER_ROUTING_DEFAULTS.maxLostPlaces + 1);
});

void test('a buyer that also pays sends a free question again when its connection fails', async (t) => {
  const { outcome, executions, held } = await throughRouter(t, 2, {
    failure: unreached,
    key: true,
  });
  assert.equal(outcome, ANSWER.text);
  assert.equal(executions, 3);
  assert.ok(held.every((reserved) => !reserved));
});

void test('a buyer that also pays does not ask a seller whose connection always fails without end', async (t) => {
  const { outcome, executions, held } = await throughRouter(t, Infinity, {
    failure: unreached,
    key: true,
  });
  assert.ok(outcome instanceof FreeSelectionFailure);
  assert.equal(outcome.decision.code, SELLER_SELECTION_CODES.NO_CANDIDATES);
  assert.equal(executions, BUYER_ROUTING_DEFAULTS.maxLostPlaces + 1);
  assert.ok(held.every((reserved) => !reserved));
});

void test('a buyer that also pays waits the same way for a free seller', async (t) => {
  const { outcome, executions } = await throughRouter(t, 2);
  assert.equal(outcome, ANSWER.text);
  assert.equal(executions, 3);
});

void test('a key holds nothing while its free question waits its turn', async (t) => {
  const { outcome, held } = await throughRouter(t, 1, { key: true });
  assert.equal(outcome, ANSWER.text);
  assert.ok(held.length > 1);
  assert.ok(held.every((reserved) => !reserved));
});

void test('text already delivered ends the question with the answer of the seller', async (t) => {
  const { outcome, executions } = await throughRouter(t, 1, { partial: true });
  assert.ok(outcome instanceof FreeClientError);
  assert.equal(outcome.code, FREE_EXECUTION_CODES.BUSY);
  assert.equal(executions, 1);
});

const ENDS = {
  'the seller cooling down': new FreeSelectionFailure(
    { ok: false, code: SELLER_SELECTION_CODES.NO_CANDIDATES },
    Date.now() + 60_000,
  ),
  'the queue running out of time': new BuyerRoutingError(
    BUYER_ROUTING_CODES.QUEUE_TIMEOUT,
  ),
  'a short wallet': new InsufficientWalletBalanceError({
    required_atomic: '1000000',
    balance_atomic: '0',
    network: 'network',
    mint: 'mint',
    deposit_address: 'buyer',
  }),
};
for (const [name, then] of Object.entries(ENDS))
  void test(`a prompt a seller already read is never called unsent when the wait ends with ${name}`, async (t) => {
    const { outcome, executions } = await throughRouter(t, 1, { then });
    assert.equal(executions, 1);
    const view = classifyPaidError(outcome) ?? freeErrorView(outcome);
    assert.equal(view.neverSent, false);
  });

void test('a question that keeps losing its place ends as busy, never as not sent', async (t) => {
  const { outcome, executions } = await throughRouter(t, Infinity);
  assert.ok(outcome instanceof FreeClientError);
  assert.equal(outcome.code, FREE_EXECUTION_CODES.BUSY);
  assert.equal(outcome.sent, true);
  assert.equal(executions, BUYER_ROUTING_DEFAULTS.maxLostPlaces + 1);
});
