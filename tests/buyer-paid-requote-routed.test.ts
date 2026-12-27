import assert from 'node:assert/strict';
import test from 'node:test';

import { idleSellersFor } from '@gyblos/buyer/idle-sparing';
import type { ChatRequestDispatch } from '@gyblos/buyer/model-routes';
import type { SessionState } from '@gyblos/buyer/session-manager';
import {
  ClosedChannelQuoteError,
  ExpiredFundedQuoteError,
  UnsentSessionPreflightError,
} from '@gyblos/node/batch-buyer';
import { InsufficientWalletBalanceError } from '@gyblos/node/buyer-paid-error';
import {
  UnsentLongRequestError,
  UnsentSellerChoiceError,
} from '@gyblos/node/buyer-session';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import {
  portsFor,
  routeSetup,
  type RoutedPorts,
} from './support/requote-routed';

void test('routePorts: a re-quote the wallet cannot cover ends with the shortfall, with no second send and every route pinned to the same seller', async (t) => {
  const setup = await routeSetup(t);
  const { first, second, nodeId } = setup;
  const shortfall = {
    required_atomic: '2',
    balance_atomic: '1',
    network: first.offer.network,
    mint: first.offer.mint,
    deposit_address: 'test-deposit-address',
  };
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const executed: string[] = [];
  const routes: { pinnedNodeId?: string; waitingFor?: string }[] = [];
  const manager = {
    preflight: async (quote: typeof first) => {
      if (quote.offer.requestId === second.offer.requestId)
        throw new InsufficientWalletBalanceError(shortfall);
    },
    checkChannel: async () => {},
    execute: async (quote: typeof first): Promise<never> => {
      executed.push(quote.offer.requestId);
      throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      routes,
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof InsufficientWalletBalanceError &&
      failure.shortfall === shortfall &&
      !(failure instanceof UnsentSellerChoiceError),
  );
  assert.equal(executed.length, 1);
  assert.equal(routes.length, 1);
  assert.ok(routes.every((route) => route.pinnedNodeId === nodeId));
});

void test('routePorts: a re-quoted attempt does not inherit the replacement consent of the first attempt', async (t) => {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const consent: boolean[] = [];
  const requotedFlags: boolean[] = [];
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async (
      _quote,
      _signal,
      _intent,
      _delegated,
      confirmed,
      requoted,
    ) => {
      consent.push(confirmed === true);
      requotedFlags.push(requoted === true);
    },
    execute: async (quote): Promise<never> => {
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('stop after the re-quoted attempt');
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      {
        selection: setup.request.selection,
        maxTokens: 10,
        dispatch,
        replacementConfirmed: true,
      },
      state,
      [],
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof Error &&
      failure.message === 'stop after the re-quoted attempt',
  );
  assert.deepEqual(consent, [true, false]);
  assert.deepEqual(requotedFlags, [false, true]);
});

void test('routePorts: a seller kept while the public list does not show it is paid only from the channel it has, unless the buyer confirmed a new deposit', async (t) => {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const asked = async (unlisted: boolean, replacementConfirmed?: true) => {
    const coveredOnly: boolean[] = [];
    const seller = {
      owner: first.offer.owner,
      nodeId,
      relayUrl: null,
      directAddresses: [],
    };
    const winner = {
      nodeId,
      quote: first,
      seller,
      ...(unlisted ? { unlisted: true as const } : {}),
    };
    await assert.rejects(
      portsFor(
        setup,
        {
          preflight: async () => {},
          checkChannel: async (...args) => {
            coveredOnly.push(args[5] === true);
          },
          execute: async () => {
            throw new Error('stop at the first attempt');
          },
          unresolved: async () => false,
          pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
          retired: async () => ({
            blocker: null,
            channelRemainingAtomic: null,
          }),
        },
        {
          selection: setup.request.selection,
          maxTokens: 10,
          dispatch: { paid: false, dispatched: false },
          ...(replacementConfirmed && { replacementConfirmed }),
        },
        { selections: new Map(), sending: new Map() },
        [],
      ).paid(winner, new AbortController().signal, () => {}),
      /stop at the first attempt/,
    );
    return coveredOnly;
  };
  assert.deepEqual(await asked(false), [false]);
  assert.deepEqual(await asked(true), [true]);
  assert.deepEqual(await asked(true, true), [false]);
});

void test('routePorts: a long request refused on the re-quoted attempt ends as UNAVAILABLE', async (t) => {
  const setup = await routeSetup(t);
  const { first, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (quote): Promise<never> => {
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new UnsentLongRequestError(nodeId, new Error('refused'));
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  const routes: { pinnedNodeId?: string; waitingFor?: string }[] = [];
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      routes,
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof UnsentSellerChoiceError &&
      failure.code === SESSION_CODES.UNAVAILABLE,
  );
  assert.equal(routes.length, 1);
  assert.ok(routes.every((route) => route.pinnedNodeId === nodeId));
});

void test('routePorts: a re-quote above the buyer price ceilings is refused as a price change, not as an expired quote', async (t) => {
  const setup = await routeSetup(t, {
    prices: {
      inputAtomicPerMtok: '2000000',
      outputAtomicPerMtok: '2000000',
    },
  });
  const { first, second, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const manager: RoutedPorts['manager'] = {
    preflight: async (quote) => {
      if (quote.offer.requestId === second.offer.requestId)
        throw new UnsentSessionPreflightError(
          PAID_EXECUTION_CODES.BUDGET_EXHAUSTED,
        );
    },
    checkChannel: async () => {},
    execute: async (quote): Promise<never> => {
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('the re-quoted attempt must not run');
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      [],
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof UnsentSellerChoiceError &&
      failure.code === SESSION_CODES.PRICE_CHANGED,
  );
});

void test('routePorts: a re-quote whose channel check refuses a replacement ends as UNAVAILABLE and is not sent', async (t) => {
  const setup = await routeSetup(t);
  const { first, second, nodeId } = setup;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async (quote) => {
      if (quote.offer.requestId === second.offer.requestId)
        throw new UnsentSellerChoiceError(
          SESSION_CODES.REPLACEMENT_REQUIRED,
          nodeId,
        );
    },
    execute: async (quote): Promise<never> => {
      if (quote.offer.requestId === first.offer.requestId)
        throw new ExpiredFundedQuoteError(PAID_EXECUTION_CODES.EXPIRED);
      throw new Error('the re-quoted attempt must not be sent');
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      { selection: setup.request.selection, maxTokens: 10, dispatch },
      state,
      [],
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    (failure: unknown) =>
      failure instanceof UnsentSellerChoiceError &&
      failure.code === SESSION_CODES.UNAVAILABLE,
  );
});

void test('routePorts: a question quoted again before its channel opens still leaves the idle deposits alone when another seller has a usable open channel', async (t) => {
  const setup = await routeSetup(t);
  const { first, second, nodeId } = setup;
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const idleSellers = idleSellersFor(state, () => []);
  const seen: [string, boolean][] = [];
  const manager: RoutedPorts['manager'] = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async ({ offer }): Promise<never> => {
      seen.push([offer.requestId, idleSellers(offer.requestId) === undefined]);
      if (offer.requestId === first.offer.requestId)
        throw new ClosedChannelQuoteError(nodeId);
      throw new Error('stop after the second quote');
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  await assert.rejects(
    portsFor(
      setup,
      manager,
      {
        selection: setup.request.selection,
        maxTokens: 10,
        dispatch: { paid: false, dispatched: false },
      },
      state,
      [],
      { usable: async () => ['another seller'] },
    ).paid({ nodeId, quote: first }, new AbortController().signal, () => {}),
    { message: 'stop after the second quote' },
  );
  const quotes = [first.offer.requestId, second.offer.requestId];
  assert.deepEqual(
    seen,
    quotes.map((id) => [id, false]),
  );
  assert.deepEqual(quotes.map(idleSellers), [undefined, undefined]);
});
