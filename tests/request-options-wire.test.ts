import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  BATCH_CHANNEL,
  batchExecutionDigest,
  buildBatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import {
  CONTROL_CODES,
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
import { offerDigestV2, parseOfferV2 } from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  optionValues,
  requestedOptions,
  type RequestOptions,
} from '@gyblos/protocol/request-options';
import { signingBytes } from '@gyblos/protocol/signing';
import type { ToolChatMessage } from '@gyblos/protocol/tools';

interface Execution {
  quote: SignedOfferV2;
  input: {
    messages: ToolChatMessage[];
    maxTokens: number;
    options: RequestOptions;
  };
}
const vector: {
  request: { params: { options: string[] } };
  requestDigest: string;
  requestSigningHex: string;
  offerDigest: string;
  offerSigningHex: string;
  free: Execution;
  freeDigest: string;
  freeSigningHex: string;
  executionSigningHex: string;
  execution: Execution & { channelId: string };
  executionDigest: string;
} = JSON.parse(
  await readFile(
    new URL(
      import.meta.resolve('@gyblos/protocol/vectors/request-options-v1.json'),
    ),
    'utf8',
  ),
);
const hex = (domain: string, value: unknown) =>
  Buffer.from(signingBytes(domain, value)).toString('hex');
const asked = ({ messages, maxTokens, options }: Execution['input']) => ({
  messages,
  maxTokens,
  options,
});

void test('a query names the options it needs, known here or not, and the offer signs the ones it serves', async () => {
  const { request, execution } = vector;
  assert.deepEqual(parseControlQuery(request), request);
  assert.equal(await controlRequestDigest(request), vector.requestDigest);
  assert.equal(hex(CONTROL_DOMAINS.REQUEST, request), vector.requestSigningHex);
  const { offer } = execution.quote;
  assert.deepEqual(parseOfferV2(offer), offer);
  assert.equal(await offerDigestV2(offer), vector.offerDigest);
  assert.equal(hex(CONTROL_DOMAINS.OFFER, offer), vector.offerSigningHex);
});

void test('both channels sign the value of every option', async () => {
  const { free, execution } = vector;
  assert.deepEqual(
    buildFreeExecutionRequest(free.quote, asked(free.input)),
    free,
  );
  assert.equal(await freeExecutionDigest(free), vector.freeDigest);
  assert.equal(hex(FREE_EXECUTION.requestDomain, free), vector.freeSigningHex);
  const built = buildBatchExecutionRequest(
    execution.channelId,
    execution.quote,
    asked(execution.input),
  );
  assert.deepEqual(built, execution);
  assert.equal(await batchExecutionDigest(built), vector.executionDigest);
  assert.equal(
    hex(BATCH_CHANNEL.requestDomain, built),
    vector.executionSigningHex,
  );
});

void test('an option list that is empty, repeated, too long or not made of names is refused', () => {
  const { request, execution } = vector;
  const { offer } = execution.quote;
  for (const options of [
    [],
    ['seed', 'seed'],
    ['Seed'],
    ['top-p'],
    [''],
    [7],
    ['a'.repeat(33)],
    Array.from({ length: 17 }, (_, index) => `option_${'x'.repeat(index)}`),
    'seed',
    null,
    { seed: true },
  ]) {
    assert.throws(
      () =>
        parseControlQuery({
          ...request,
          params: { ...request.params, options },
        }),
      { code: CONTROL_CODES.INVALID },
      JSON.stringify(options),
    );
    assert.throws(
      () => parseOfferV2({ ...offer, options }),
      { code: CONTROL_CODES.INVALID },
      JSON.stringify(options),
    );
  }
});

void test('a value out of its range, of another type or of an unknown option is refused on both channels', () => {
  const { free, execution } = vector;
  for (const options of [
    {},
    null,
    [],
    { temperature: 0.7 },
    { temperature: '700000' },
    { temperature: -1 },
    { temperature: 2_000_001 },
    { top_p: 1_000_001 },
    { top_p: -1 },
    { presence_penalty: 2_000_001 },
    { frequency_penalty: -2_000_001 },
    { seed: Number.MAX_SAFE_INTEGER + 1 },
    { seed: 1, later_option: 1 },
  ]) {
    const label = JSON.stringify(options);
    assert.throws(
      () =>
        parseFreeExecutionRequest({
          ...free,
          input: { ...free.input, options },
        }),
      { code: FREE_EXECUTION_CODES.INVALID },
      label,
    );
    assert.throws(
      () =>
        buildBatchExecutionRequest(execution.channelId, execution.quote, {
          ...asked(execution.input),
          options: options as RequestOptions,
        }),
      { code: PAID_EXECUTION_CODES.INVALID },
      label,
    );
  }
});

void test('an option the signed offer does not list is refused, and one it lists may be left out', () => {
  const { free, execution } = vector;
  const { options: _served, ...older } = execution.quote.offer;
  const seedOnly = { ...execution.quote.offer, options: ['seed'] };
  for (const offer of [older, seedOnly])
    assert.throws(
      () =>
        buildBatchExecutionRequest(
          execution.channelId,
          { ...execution.quote, offer },
          asked(execution.input),
        ),
      { code: PAID_EXECUTION_CODES.BINDING },
    );
  const { options: _free, ...olderFree } = free.quote.offer;
  assert.throws(
    () =>
      buildFreeExecutionRequest(
        { ...free.quote, offer: olderFree },
        asked(free.input),
      ),
    { code: FREE_EXECUTION_CODES.BINDING },
  );
  const { messages, maxTokens } = free.input;
  assert.equal(
    buildFreeExecutionRequest(free.quote, { messages, maxTokens }).input
      .options,
    undefined,
  );
});

void test('an engine receives decimals again and only the options asked for', () => {
  const { options } = vector.execution.input;
  assert.deepEqual(optionValues(options), {
    temperature: 0.7,
    top_p: 0.9,
    presence_penalty: -0.5,
    frequency_penalty: 2,
    seed: -7,
  });
  assert.deepEqual(optionValues(undefined), {});
  assert.deepEqual(requestedOptions({ options: { seed: 0 } }), ['seed']);
  assert.deepEqual(requestedOptions({}), []);
});
