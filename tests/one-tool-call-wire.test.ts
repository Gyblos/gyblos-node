import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  BATCH_CHANNEL,
  batchExecutionDigest,
  buildBatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_DOMAINS,
  FREE_EXECUTION,
  FREE_EXECUTION_CODES,
} from '@gyblos/protocol/constants';
import {
  controlRequestDigest,
  parseControlQuery,
} from '@gyblos/protocol/control-requests';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import {
  buildFreeExecutionRequest,
  freeExecutionDigest,
  parseFreeExecutionRequest,
} from '@gyblos/protocol/free-execution';
import type { InferenceBuildInput } from '@gyblos/protocol/inference';
import { offerDigestV2 } from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  optionValues,
  requestedOptions,
} from '@gyblos/protocol/request-options';
import { signingBytes } from '@gyblos/protocol/signing';
import { checkToolCalls } from '@gyblos/protocol/tools';

interface Execution {
  quote: SignedOfferV2;
  input: InferenceBuildInput;
}
const vector: {
  request: unknown;
  requestDigest: string;
  requestSigningHex: string;
  offerDigest: string;
  offerSigningHex: string;
  free: Execution;
  freeDigest: string;
  freeSigningHex: string;
  execution: Execution & { channelId: string };
  executionDigest: string;
  executionSigningHex: string;
} = JSON.parse(
  await readFile(
    new URL(
      import.meta
        .resolve('@gyblos/protocol/vectors/request-options-one-tool-v1.json'),
    ),
    'utf8',
  ),
);
const hex = (domain: string, value: unknown) =>
  Buffer.from(signingBytes(domain, value)).toString('hex');
const asked = ({
  messages,
  maxTokens,
  tools,
  toolChoice,
  options,
}: InferenceBuildInput) => ({
  messages,
  maxTokens,
  ...(tools ? { tools } : {}),
  ...(toolChoice ? { toolChoice } : {}),
  ...(options ? { options } : {}),
});

void test('one tool call at a time is asked, offered and signed on both channels', async () => {
  const { request, free, execution } = vector;
  assert.deepEqual(parseControlQuery(request), request);
  assert.equal(
    await controlRequestDigest(parseControlQuery(request)),
    vector.requestDigest,
  );
  assert.equal(hex(CONTROL_DOMAINS.REQUEST, request), vector.requestSigningHex);
  const { offer } = execution.quote;
  assert.equal(await offerDigestV2(offer), vector.offerDigest);
  assert.equal(hex(CONTROL_DOMAINS.OFFER, offer), vector.offerSigningHex);
  const freeRequest = buildFreeExecutionRequest(free.quote, asked(free.input));
  assert.deepEqual(freeRequest, free);
  assert.equal(await freeExecutionDigest(freeRequest), vector.freeDigest);
  assert.equal(hex(FREE_EXECUTION.requestDomain, free), vector.freeSigningHex);
  const paid = buildBatchExecutionRequest(
    execution.channelId,
    execution.quote,
    asked(execution.input),
  );
  assert.deepEqual(paid, execution);
  assert.equal(await batchExecutionDigest(paid), vector.executionDigest);
  assert.equal(
    hex(BATCH_CHANNEL.requestDomain, paid),
    vector.executionSigningHex,
  );
});

void test('its only value is false, and it needs a signed offer that lists it', () => {
  const { free, execution } = vector;
  for (const value of [true, 0, 1, null, 'false', {}]) {
    const options = { parallel_tool_calls: value };
    assert.throws(
      () =>
        parseFreeExecutionRequest({
          ...free,
          input: { ...free.input, options },
        }),
      { code: FREE_EXECUTION_CODES.INVALID },
      String(value),
    );
  }
  const { options: _listed, ...older } = execution.quote.offer;
  assert.throws(
    () =>
      buildBatchExecutionRequest(
        execution.channelId,
        { ...execution.quote, offer: older },
        asked(execution.input),
      ),
    { code: PAID_EXECUTION_CODES.BINDING },
  );
});

void test('it is a name the request needs and never a value spread into an engine request', () => {
  const options = { parallel_tool_calls: false, seed: 7 } as const;
  assert.deepEqual(requestedOptions({ options }), [
    'seed',
    'parallel_tool_calls',
  ]);
  assert.deepEqual(optionValues(options), { seed: 7 });
});

void test('a result with a second call is refused only when one at a time was asked', () => {
  const { tools } = vector.execution.input;
  const call = { name: 'get_time', arguments: '{}' };
  const calls = [
    { ...call, id: 'a' },
    { ...call, id: 'b' },
  ];
  const { options } = vector.execution.input;
  checkToolCalls({ tools }, calls);
  checkToolCalls({ tools, options: { seed: 7 } }, calls);
  checkToolCalls({ tools, options }, calls.slice(0, 1));
  assert.throws(() => checkToolCalls({ tools, options }, calls));
});
