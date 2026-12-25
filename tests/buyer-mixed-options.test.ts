import assert from 'node:assert/strict';
import { test } from 'node:test';

import { executeBuyerFree } from '@gyblos/buyer/free-execution';
import type { OptionInput } from '@gyblos/buyer/option-needs';
import { createOptionRefusals } from '@gyblos/buyer/option-refusals';
import { DeclinedChannelRequest } from '@gyblos/node/batch-buyer';
import {
  REQUEST_OPTIONS,
  type RequestOption,
} from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { freeSellerFixture } from './support/free-seller';
import { answer, FIRST, refusal, SECOND } from './support/option-question';
import { portsFor, routeSetup } from './support/requote-routed';

const { TEMPERATURE, PARALLEL_TOOL_CALLS } = REQUEST_OPTIONS;
const IDLE = { blocker: null, channelRemainingAtomic: null };
const mixed: OptionInput = {
  messages: [{ role: 'user', content: 'hello' }],
  maxTokens: 10,
  options: { temperature: 200_000, parallel_tool_calls: false },
  preferred: [TEMPERATURE],
};
void test('a free seller that refuses an optional and a needed option is asked again with the needed one only', async () => {
  const { quote } = await (await freeSellerFixture()).request();
  const memory = createOptionRefusals();
  const names = [TEMPERATURE, PARALLEL_TOOL_CALLS];
  const { selection } = quote.offer;
  const sent: [string, unknown][] = [];
  const result = await executeBuyerFree(
    mixed,
    {
      resendAfterSend: true,
      optionRefusals: memory,
      select: async (excluded, _signal, needs) => {
        const nodeId = excluded.has(FIRST) ? SECOND : FIRST;
        const refused =
          needs?.optionRefusals?.refused(
            nodeId,
            selection,
            names,
            Date.now(),
          ) ?? [];
        const options = names.filter((name) => !refused.includes(name));
        return {
          nodeId,
          quote: { ...quote, offer: { ...quote.offer, nodeId, options } },
        };
      },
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
    [SECOND, { parallel_tool_calls: false }],
  ]);
  assert.deepEqual(memory.doubted(FIRST, selection, names, Date.now()), [
    PARALLEL_TOOL_CALLS,
  ]);
});

void test('a paid seller that refuses both kinds keeps the needed option, then leaves the question to another one', async (t) => {
  const setup = await routeSetup(t);
  const refusals = createOptionRefusals();
  const names = [TEMPERATURE, PARALLEL_TOOL_CALLS];
  const late = () =>
    refusals.deferred(FIRST, setup.first.offer.selection, names, Date.now());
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
            return listing([PARALLEL_TOOL_CALLS]);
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
  assert.deepEqual(late(), [PARALLEL_TOOL_CALLS]);
});
