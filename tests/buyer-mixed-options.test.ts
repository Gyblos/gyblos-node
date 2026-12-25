import assert from 'node:assert/strict';
import { test } from 'node:test';

import { executeBuyerFree } from '@gyblos/buyer/free-execution';
import type { OptionInput } from '@gyblos/buyer/option-needs';
import { createOptionRefusals } from '@gyblos/buyer/option-refusals';
import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION_CODES,
  REQUEST_OPTIONS,
  type RequestOption,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { FreeClientError } from '@gyblos/transport-iroh/free-client';

import { freeSellerFixture } from './support/free-seller';
import { portsFor, routeSetup } from './support/requote-routed';

const { TEMPERATURE, PARALLEL_TOOL_CALLS } = REQUEST_OPTIONS;
const FIRST = 'a'.repeat(64);
const SECOND = 'b'.repeat(64);
const IDLE = { blocker: null, channelRemainingAtomic: null };
const mixed: OptionInput = {
  messages: [{ role: 'user', content: 'hello' }],
  maxTokens: 10,
  options: { temperature: 200_000, parallel_tool_calls: false },
  preferred: [TEMPERATURE],
};
const refusal = () =>
  new FreeClientError(FREE_EXECUTION_CODES.UNSUPPORTED, true, true);
const answer = {
  text: 'answer',
  usage: { inputTokens: 4, outputTokens: 2 },
  finishReason: ENGINE_DONE_REASONS.STOP,
};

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
