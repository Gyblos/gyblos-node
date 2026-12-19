import assert from 'node:assert/strict';
import test from 'node:test';

import { FREE_BUYER_CODES, FREE_BUYER_STARTUP } from '@gyblos/buyer/constants';
import type { FreeBuyerDependencies } from '@gyblos/buyer/free-execution';
import type { ChatResult } from '@gyblos/buyer/free-sse';
import {
  dispatchWrite,
  type ChatRequestDispatch,
} from '@gyblos/buyer/model-routes';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import {
  desktopPermissions,
  sessionTransport,
  type SessionState,
} from '@gyblos/buyer/session-manager';
import {
  overbilledPort,
  refusals,
  RetiredSellerChannel,
} from '@gyblos/buyer/session-retirement';
import {
  executePaidSession,
  routePorts,
} from '@gyblos/buyer/session-startup-ports';
import { HTTP_STATUS } from '@gyblos/config';
import { CONFIG_ASSET_LABELS } from '@gyblos/config/constants';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { ROLE_CONFIG_SCHEMA_VERSION } from '@gyblos/node/constants';
import type { RoleConfig } from '@gyblos/node/roles';
import { sessionApproval } from '@gyblos/node/session-accounting';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  ENGINE_DONE_REASONS,
  P2P_ROLES,
  REASONING_LEVELS,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import {
  batchConversation,
  CONVERSATION_INPUT,
} from './support/batch-conversation';
import { selectionFixture } from './support/buyer-selection';

const stalled = (signal: AbortSignal) =>
  new Promise<void>((resolve) =>
    signal.addEventListener('abort', () => resolve(), { once: true }),
  );

void test('executePaidSession marks the request dispatched when the transport pre-write hook fires, so a later deadline answers never_sent false', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const id = quote.offer.requestId;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const controller = new AbortController();
  const manager: Parameters<typeof executePaidSession>[0] = {
    unresolved: async () => false,
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (_quote, _input, signal) => {
      state.sending.get(id)?.();
      await stalled(signal);
      throw signal.reason;
    },
  };
  const timeout = new DOMException('Request timed out', 'TimeoutError');
  setTimeout(() => controller.abort(timeout), 20);
  await assert.rejects(
    executePaidSession(
      manager,
      state,
      { nodeId: quote.offer.nodeId, quote },
      CONVERSATION_INPUT,
      controller.signal,
      undefined,
      () => {},
      undefined,
      undefined,
      undefined,
      dispatch,
    ),
    (error: unknown) => error === timeout,
  );
  assert.equal(dispatch.paid, true);
  assert.equal(dispatch.dispatched, true);
  const view = classifyPaidError(timeout, dispatch);
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.neverSent, false);
});

void test('executePaidSession with no seller write leaves never_sent provably true', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const controller = new AbortController();
  const manager: Parameters<typeof executePaidSession>[0] = {
    unresolved: async () => false,
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (_quote, _input, signal) => {
      await stalled(signal);
      throw signal.reason;
    },
  };
  const timeout = new DOMException('Request timed out', 'TimeoutError');
  setTimeout(() => controller.abort(timeout), 20);
  await assert.rejects(
    executePaidSession(
      manager,
      state,
      { nodeId: quote.offer.nodeId, quote },
      CONVERSATION_INPUT,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      dispatch,
    ),
    (error: unknown) => error === timeout,
  );
  assert.equal(dispatch.paid, true);
  assert.equal(dispatch.dispatched, false);
  const view = classifyPaidError(timeout, dispatch);
  assert.equal(view?.code, PAID_EXECUTION_CODES.TIMEOUT);
  assert.equal(view?.neverSent, true);
});

void test('beforeInference marks the selected request dispatched', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const id = quote.offer.requestId;
  const dispatch: ChatRequestDispatch = { paid: true, dispatched: false };
  const state: SessionState = {
    selections: new Map([
      [id, { nodeId: quote.offer.nodeId, quote, dispatch }],
    ]),
    sending: new Map(),
  };
  await desktopPermissions(state, false).beforeInference?.(
    id,
    {
      channelId: '11'.repeat(16),
      sellerNodeId: '34'.repeat(32),
      requestId: id,
      baseAtomic: '0',
    },
    'digest',
  );
  assert.equal(dispatch.dispatched, true);
});

void test('a PREPARE/OPEN write to a seller marks the request dispatched', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const id = quote.offer.requestId;
  const dispatch: ChatRequestDispatch = { paid: true, dispatched: false };
  const selections: SessionState['selections'] = new Map([
    [id, { nodeId: quote.offer.nodeId, quote, dispatch }],
  ]);
  const opening: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: id,
    method: BATCH_METHODS.OPEN,
    params: { payload: 'synthetic opaque opening', quote },
  };
  dispatchWrite(selections, opening);
  assert.equal(dispatch.dispatched, true);
});

void test('sessionTransport marks the selected request dispatched on an OPEN write, not on quote-less writes', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const id = quote.offer.requestId;
  const dispatch: ChatRequestDispatch = { paid: true, dispatched: false };
  const state: SessionState = {
    selections: new Map([
      [id, { nodeId: quote.offer.nodeId, quote, dispatch }],
    ]),
    sending: new Map(),
  };
  const transport = sessionTransport(state, false);
  assert.equal(typeof transport.beforeDispatch, 'function');
  const opening: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: id,
    method: BATCH_METHODS.OPEN,
    params: { payload: 'synthetic opaque opening', quote },
  };
  transport.beforeDispatch?.(opening);
  assert.equal(dispatch.dispatched, true);
  dispatch.dispatched = false;
  const snapshot: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: 'aa'.repeat(16),
    method: BATCH_METHODS.SNAPSHOT,
    params: { channelId: '11'.repeat(16) },
  };
  transport.beforeDispatch?.(snapshot);
  assert.equal(dispatch.dispatched, false);
});

void test('routePorts: a paid attempt rerouted to the free port whose seller receives the prompt and stalls leaves never_sent false', async (t) => {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const nodeId = quote.offer.nodeId;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const role: RoleConfig = {
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    rpcUrl: 'http://127.0.0.1:1',
    mint: quote.offer.mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: '12'.repeat(32),
    role: P2P_ROLES.BUYER,
    buyer: quote.offer.buyer,
  };
  const request = {
    ...run.config.request,
    maxTokens: 10,
    reasoning: REASONING_LEVELS.OFF,
    lowestReasoning: null,
    network: quote.offer.network,
    asset: quote.offer.mint,
  };
  const dependencies: FreeBuyerDependencies = {
    select: async () => ({ nodeId, quote }),
    execute: async (_winner, _req, signal, _onDelta, beforeExecute) => {
      beforeExecute?.();
      await stalled(signal);
      throw signal.reason;
    },
  };
  const manager = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (): Promise<never> => {
      throw new UnsentSellerBusyError(nodeId);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  const ports = routePorts({
    context: {
      prepared: { config: { ...run.config, request } },
      role,
      dependencies,
    },
    manager,
    state,
    request,
    input: CONVERSATION_INPUT,
    permission: undefined,
    onDelta: undefined,
    model: { selection: request.selection, maxTokens: 10, dispatch },
    onUnfit: () => {},
    retries: delegatedFreeResends(false),
    long: refusals(state, {}),
    select: async () => ({ nodeId, quote }),
  });
  const controller = new AbortController();
  await assert.rejects(
    ports.paid({ nodeId, quote }, controller.signal, () => {}),
    (error: unknown) => error instanceof UnsentSellerBusyError,
  );
  assert.equal(dispatch.paid, true);
  const timeout = new DOMException('Request timed out', 'TimeoutError');
  setTimeout(() => controller.abort(timeout), 20);
  const freeQuote = {
    offer: {
      ...quote.offer,
      maxAtomic: '0',
      prices: { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' },
    },
    signature: quote.signature,
  };
  await assert.rejects(
    ports.free(
      { nodeId: '35'.repeat(32), quote: freeQuote },
      controller.signal,
      () => {},
    ),
  );
  assert.equal(dispatch.paid, false);
  assert.equal(dispatch.dispatched, true);
  const view = classifyPaidError(timeout, dispatch);
  assert.equal(view?.code, FREE_BUYER_CODES.TIMEOUT);
  assert.equal(view?.neverSent, false);
});

void test('executePaidSession does not send to a seller stopped while its channel was being checked', async (t) => {
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const state: SessionState = { selections: new Map(), sending: new Map() };
  let sent = 0;
  const manager: Parameters<typeof executePaidSession>[0] = {
    unresolved: async () => false,
    preflight: async () => {},
    checkChannel: async () => {
      overbilledPort(state).onOverbilled(quote.offer.nodeId);
    },
    execute: async () => {
      sent += 1;
      throw new Error('a stopped seller was sent to');
    },
  };
  await assert.rejects(
    executePaidSession(
      manager,
      state,
      { nodeId: quote.offer.nodeId, quote },
      CONVERSATION_INPUT,
      new AbortController().signal,
    ),
    (error: unknown) =>
      error instanceof RetiredSellerChannel &&
      error.nodeId === quote.offer.nodeId,
  );
  assert.equal(sent, 0);
});

void test('a paid attempt with a non-off reasoning level is refused before the session manager is reached', async (t) => {
  const run = await selectionFixture();
  t.after(() => run.wire.close());
  const f = await batchConversation();
  t.after(f.close);
  const quote = await f.quote(1);
  const nodeId = quote.offer.nodeId;
  const dispatch: ChatRequestDispatch = { paid: false, dispatched: false };
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const role: RoleConfig = {
    schemaVersion: ROLE_CONFIG_SCHEMA_VERSION,
    rpcUrl: 'http://127.0.0.1:1',
    mint: quote.offer.mint,
    assetLabel: CONFIG_ASSET_LABELS.TEST_TOKEN,
    nodeId: '12'.repeat(32),
    role: P2P_ROLES.BUYER,
    buyer: quote.offer.buyer,
  };
  const request = {
    ...run.config.request,
    maxTokens: 10,
    reasoning: REASONING_LEVELS.HIGH,
    lowestReasoning: null,
    network: quote.offer.network,
    asset: quote.offer.mint,
  };
  let reached = false;
  const dependencies: FreeBuyerDependencies = {
    select: async () => ({ nodeId, quote }),
    execute: async () => {
      throw new Error('the free port is not used by this test');
    },
  };
  const manager = {
    preflight: async () => {},
    checkChannel: async () => {},
    execute: async (): Promise<never> => {
      reached = true;
      throw new UnsentSellerBusyError(nodeId);
    },
    unresolved: async () => false,
    pinned: async () => ({ blocker: null, channelRemainingAtomic: null }),
    retired: async () => ({ blocker: null, channelRemainingAtomic: null }),
  };
  const ports = routePorts({
    context: {
      prepared: { config: { ...run.config, request } },
      role,
      dependencies,
    },
    manager,
    state,
    request,
    input: CONVERSATION_INPUT,
    permission: undefined,
    onDelta: undefined,
    model: { selection: request.selection, maxTokens: 10, dispatch },
    onUnfit: () => {},
    retries: delegatedFreeResends(false),
    long: refusals(state, {}),
    select: async () => ({ nodeId, quote }),
  });
  await assert.rejects(
    ports.paid({ nodeId, quote }, new AbortController().signal, () => {}),
    (error: unknown) =>
      error instanceof Error &&
      'reason' in error &&
      error.reason === FREE_BUYER_STARTUP.REASONING,
  );
  assert.equal(reached, false);
});
