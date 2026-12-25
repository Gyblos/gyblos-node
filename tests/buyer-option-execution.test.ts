import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  executeApiKey,
  executeApiKeySession,
} from '@gyblos/buyer/api-key-execution';
import { chatErrorMessage, chatErrorView } from '@gyblos/buyer/chat-errors';
import {
  executeBuyerFree,
  type FreeBuyerDependencies,
} from '@gyblos/buyer/free-execution';
import type { OptionInput } from '@gyblos/buyer/option-needs';
import { createOptionRefusals } from '@gyblos/buyer/option-refusals';
import { delegatedFreeResends } from '@gyblos/buyer/quote-selection';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import type { SessionState } from '@gyblos/buyer/session-manager';
import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_KEY_CHARGE } from '@gyblos/protocol/buyer-api-keys';
import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
  type RequestOption,
} from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { freeSellerFixture } from './support/free-seller';
import {
  portsFor,
  routeSetup,
  type RoutedPorts,
} from './support/requote-routed';

const { TEMPERATURE, PARALLEL_TOOL_CALLS } = REQUEST_OPTIONS;
const FIRST = 'a'.repeat(64);
const SECOND = 'b'.repeat(64);
const IDLE = { blocker: null, channelRemainingAtomic: null };
const serving = (quote: SignedOfferV2, nodeId: string, listed: boolean) => ({
  ...quote,
  offer: {
    ...quote.offer,
    nodeId,
    ...(listed && { options: [TEMPERATURE] }),
  },
});
const question = (required: boolean): OptionInput => ({
  messages: [{ role: 'user', content: 'hello' }],
  maxTokens: 10,
  options: { temperature: 200_000 },
  ...(!required && { preferred: [TEMPERATURE] }),
});
const mixed: OptionInput = {
  ...question(false),
  options: { temperature: 200_000, parallel_tool_calls: false },
};
const refusal = () =>
  new FreeClientError(FREE_EXECUTION_CODES.UNSUPPORTED, true, true);
const answer = {
  text: 'answer',
  usage: { inputTokens: 4, outputTokens: 2 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};

async function freeRun(required: boolean, sellers: string[], shown = false) {
  const { quote } = await (await freeSellerFixture()).request();
  const refused = new Set<string>();
  const sent: [string, unknown][] = [];
  const dependencies: FreeBuyerDependencies = {
    resendAfterSend: true,
    select: async (excluded) => {
      const nodeId = sellers.find((seller) => !excluded.has(seller));
      if (!nodeId) throw new Error('no seller left');
      return {
        nodeId,
        quote: serving(quote, nodeId, !refused.has(nodeId)),
      };
    },
    execute: async (winner, request, _signal, onDelta) => {
      sent.push([winner.nodeId, request.input.options]);
      if (winner.nodeId !== FIRST || !request.input.options) return answer;
      if (shown) await onDelta?.('partial');
      refused.add(FIRST);
      throw refusal();
    },
  };
  const result = executeBuyerFree(
    question(required),
    dependencies,
    undefined,
    async () => {},
  );
  return { result, sent };
}

void test('a free seller whose engine refuses an optional option answers without it', async () => {
  const { result, sent } = await freeRun(false, [FIRST, SECOND]);
  assert.equal((await result).text, 'answer');
  assert.deepEqual(sent, [
    [FIRST, { temperature: 200_000 }],
    [FIRST, undefined],
  ]);
});

void test('a free seller whose engine refuses a needed option leaves the question to another one', async () => {
  const { result, sent } = await freeRun(true, [FIRST, SECOND]);
  assert.equal((await result).text, 'answer');
  assert.deepEqual(sent, [
    [FIRST, { temperature: 200_000 }],
    [SECOND, { temperature: 200_000 }],
  ]);
});

void test('without another seller, or once text was shown, the refusal is the answer', async () => {
  const alone = await freeRun(true, [FIRST]);
  await assert.rejects(alone.result, {
    code: FREE_EXECUTION_CODES.UNSUPPORTED,
  });
  const shown = await freeRun(false, [FIRST, SECOND], true);
  await assert.rejects(shown.result, {
    code: FREE_EXECUTION_CODES.UNSUPPORTED,
  });
  assert.equal(shown.sent.length, 1);
});

void test('a free seller that refuses an optional and a needed option is asked again with the needed one only', async () => {
  const { quote } = await (await freeSellerFixture()).request();
  const remembered: [string, unknown][] = [];
  const sent: [string, unknown][] = [];
  const both = {
    ...quote,
    offer: { ...quote.offer, options: [TEMPERATURE, PARALLEL_TOOL_CALLS] },
  };
  const result = await executeBuyerFree(
    mixed,
    {
      resendAfterSend: true,
      select: async (excluded) => {
        const nodeId = excluded.has(FIRST) ? SECOND : FIRST;
        const known = remembered.some(([seller]) => seller === nodeId);
        const offer = known
          ? { ...both.offer, options: [PARALLEL_TOOL_CALLS] }
          : both.offer;
        return { nodeId, quote: { ...both, offer: { ...offer, nodeId } } };
      },
      optionsRefused: ({ nodeId }, names) =>
        void remembered.push([nodeId, names]),
      execute: async ({ nodeId }, request) => {
        sent.push([nodeId, request.input.options]);
        if (nodeId === FIRST) throw refusal();
        return answer;
      },
    },
    undefined,
    async () => {},
  );
  assert.equal(result.text, 'answer');
  assert.deepEqual(sent, [
    [FIRST, mixed.options],
    [FIRST, { parallel_tool_calls: false }],
    [SECOND, mixed.options],
  ]);
  assert.deepEqual(remembered, [
    [FIRST, [TEMPERATURE]],
    [FIRST, [PARALLEL_TOOL_CALLS]],
  ]);
});

void test('a paid seller that refuses both kinds keeps the needed option, then leaves the question to another one', async (t) => {
  const setup = await routeSetup(t);
  const refusals = createOptionRefusals();
  const names = [TEMPERATURE, PARALLEL_TOOL_CALLS];
  const known = () =>
    refusals.refused(FIRST, setup.first.offer.selection, names, Date.now());
  const listing = (options: RequestOption[]) => ({
    ...setup.first,
    offer: { ...setup.first.offer, nodeId: FIRST, options },
  });
  const sent: unknown[] = [];
  const routed = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async () => {},
      checkChannel: async () => {},
      execute: async (quote, input) => {
        sent.push(input.options);
        throw new DeclinedChannelRequest(
          quote.offer.nodeId,
          PAID_EXECUTION_CODES.UNSUPPORTED,
        );
      },
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    {
      selection: setup.request.selection,
      maxTokens: 10,
      dispatch: { paid: false, dispatched: false },
    },
    { selections: new Map(), sending: new Map() },
    [],
    {
      sellers: [
        {
          nodeId: FIRST,
          get quote() {
            return listing(names.filter((name) => !known().includes(name)));
          },
        },
      ],
      input: mixed,
      optionRefusals: refusals,
      onDelta: async () => {},
    },
  );
  const result = await routed.paid(
    { nodeId: FIRST, quote: listing(names) },
    new AbortController().signal,
    () => {},
  );
  assert.equal(result, undefined);
  assert.equal(routed.takeRefusal?.(), true);
  assert.deepEqual(sent, [mixed.options, { parallel_tool_calls: false }]);
  assert.deepEqual(known(), names);
});

async function paidRun(
  t: TestContext,
  required: boolean,
  {
    shown = false,
    engineDown = false,
  }: { shown?: boolean; engineDown?: boolean } = {},
) {
  const setup = await routeSetup(t);
  const refusals = createOptionRefusals();
  const { selection } = setup.first.offer;
  const known = () =>
    refusals.refused(FIRST, selection, [TEMPERATURE], Date.now()).length > 0;
  const sent: unknown[] = [];
  const state: SessionState = { selections: new Map(), sending: new Map() };
  const execute: RoutedPorts['manager']['execute'] = async (
    quote,
    input,
    _signal,
    emit,
  ) => {
    sent.push(input.options);
    if (!input.options) throw new Error('asked without the option');
    if (shown) await emit?.('partial');
    throw new DeclinedChannelRequest(
      quote.offer.nodeId,
      engineDown
        ? PAID_EXECUTION_CODES.ENGINE
        : PAID_EXECUTION_CODES.UNSUPPORTED,
    );
  };
  const quote = serving(setup.first, FIRST, true);
  const next = {
    nodeId: FIRST,
    get quote() {
      return serving(setup.first, FIRST, !known());
    },
  };
  const routed = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: async () => {},
      checkChannel: async () => {},
      execute,
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    {
      selection: setup.request.selection,
      maxTokens: 10,
      dispatch: { paid: false, dispatched: false },
    },
    state,
    [],
    {
      sellers: [next],
      input: question(required),
      optionRefusals: refusals,
      onDelta: async () => {},
    },
  );
  const result = routed.paid(
    { nodeId: FIRST, quote },
    new AbortController().signal,
    () => {},
  );
  return { result, routed, sent, known };
}

void test('a paid seller whose engine refuses an optional option is asked again without it', async (t) => {
  const { result, sent, known } = await paidRun(t, false);
  await assert.rejects(result, /asked without the option/);
  assert.deepEqual(sent, [{ temperature: 200_000 }, undefined]);
  assert.equal(known(), true);
});

void test('a paid seller whose engine refuses a needed option leaves the question to another one', async (t) => {
  const { result, routed, sent, known } = await paidRun(t, true);
  assert.equal(await result, undefined);
  assert.equal(routed.takeRefusal?.(), true);
  assert.equal(sent.length, 1);
  assert.equal(known(), true);
});

void test('an API key question goes back to the free seller without the optional option its engine refused', async (t) => {
  const setup = await routeSetup(t);
  const zero = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
  const quoted = {
    ...setup.first,
    offer: { ...setup.first.offer, prices: zero, maxAtomic: '0' },
  };
  const free = serving(quoted, FIRST, true);
  const plain = serving(quoted, FIRST, false);
  const sent: unknown[] = [];
  setup.dependencies.execute = async (_winner, request) => {
    sent.push(request.input.options);
    if (request.input.options) throw refusal();
    return answer;
  };
  const unused = async (): Promise<never> => {
    throw new Error('nothing is paid');
  };
  const routed = portsFor(
    setup,
    {
      unresolved: async () => false,
      preflight: unused,
      checkChannel: unused,
      execute: unused,
      pinned: async () => IDLE,
      retired: async () => IDLE,
    },
    undefined,
    { selections: new Map(), sending: new Map() },
    [],
    {
      sellers: [{ nodeId: FIRST, quote: plain }],
      input: question(false),
      retries: delegatedFreeResends(true),
    },
  );
  const result = await routed.free(
    { nodeId: FIRST, quote: free },
    new AbortController().signal,
  );
  assert.equal(result?.text, 'answer');
  assert.deepEqual(sent, [{ temperature: 200_000 }, undefined]);
});

void test('once paid text was shown, or for another failure, the seller is not asked again', async (t) => {
  const shown = await paidRun(t, false, { shown: true });
  await assert.rejects(shown.result, {
    code: PAID_EXECUTION_CODES.UNSUPPORTED,
  });
  assert.equal(shown.sent.length, 1);
  const down = await paidRun(t, false, { engineDown: true });
  await assert.rejects(down.result, { code: PAID_EXECUTION_CODES.ENGINE });
  assert.equal(down.sent.length, 1);
  assert.equal(down.known(), false);
});

void test('an API key may send the question again after a refused option', async (t) => {
  const keys = await createBuyerApiKeys({
    files: { read: async () => undefined, write: async () => {} },
    scope: {
      network: 'synthetic',
      mint: '1'.repeat(32),
      payer: '2'.repeat(32),
    },
  });
  t.after(() => keys.close());
  const key = await keys.create('Synthetic', '1000');
  const reserve = (requestId: string) => ({
    maxAtomic: '100',
    requestId,
    requestDigest: 'a'.repeat(64),
    sellerNodeId: FIRST,
  });
  await executeApiKey(
    keys,
    key.id,
    new AbortController().signal,
    async (_signal, operation) => {
      await assert.rejects(
        executeApiKeySession(operation, FIRST, async () => {
          await operation!.reserve(reserve('first'));
          throw new DeclinedChannelRequest(
            FIRST,
            PAID_EXECUTION_CODES.UNSUPPORTED,
          );
        }),
      );
      assert.equal(operation!.reserved(), false);
      await operation!.reserve(reserve('second'));
      await operation!.complete('0', BUYER_KEY_CHARGE.SETTLED);
      return answer;
    },
  );
  const [row] = (await keys.snapshot()).keys;
  assert.equal(row?.reservedAtomic, '0');
  assert.equal(row?.spentAtomic, '0');
});

void test('a paid question that the seller cannot serve says that nothing was charged', () => {
  const message = (error: unknown) =>
    chatErrorMessage(chatErrorView(error, classifyPaidError));
  assert.equal(
    message(
      new DeclinedChannelRequest(FIRST, PAID_EXECUTION_CODES.UNSUPPORTED),
    ),
    "The seller can't serve this request. You were not charged.",
  );
  assert.equal(
    message(refusal()),
    'The seller does not support this execution.',
  );
});
