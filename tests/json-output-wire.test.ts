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
  type FreeExecutionBuildInput,
} from '@gyblos/protocol/free-execution';
import { offerDigestV2, parseOfferV2 } from '@gyblos/protocol/offer-v2';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  countedTools,
  optionValues,
  requestedOptions,
} from '@gyblos/protocol/request-options';
import { signingBytes } from '@gyblos/protocol/signing';
import { TOOL_LIMITS } from '@gyblos/protocol/tools';

type Input = FreeExecutionBuildInput;
interface Execution {
  quote: SignedOfferV2;
  input: Input;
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
} = JSON.parse(
  await readFile(
    new URL(
      import.meta
        .resolve('@gyblos/protocol/vectors/request-options-json-v1.json'),
    ),
    'utf8',
  ),
);
const hex = (domain: string, value: unknown) =>
  Buffer.from(signingBytes(domain, value)).toString('hex');
const asked = ({ messages, maxTokens, tools, options }: Input): Input => ({
  messages,
  maxTokens,
  ...(tools ? { tools } : {}),
  ...(options ? { options } : {}),
});
const paid = (input: Partial<Input>, options?: string[]) => {
  const { channelId, quote, input: full } = vector.execution;
  return buildBatchExecutionRequest(
    channelId,
    options ? { ...quote, offer: { ...quote.offer, options } } : quote,
    { ...asked(full), ...input },
  );
};
const freeWith = (options: unknown) =>
  parseFreeExecutionRequest({
    ...vector.free,
    input: { ...vector.free.input, options },
  });
const schemaOf = (bytes: number) =>
  JSON.stringify({
    description: 'x'.repeat(bytes - '{"description":""}'.length),
  });

void test('a quote names the JSON output it needs and both channels sign the format', async () => {
  const { request, free, execution } = vector;
  assert.equal(
    await controlRequestDigest(parseControlQuery(request)),
    vector.requestDigest,
  );
  assert.equal(hex(CONTROL_DOMAINS.REQUEST, request), vector.requestSigningHex);
  const offer = parseOfferV2(execution.quote.offer);
  assert.equal(await offerDigestV2(offer), vector.offerDigest);
  assert.equal(hex(CONTROL_DOMAINS.OFFER, offer), vector.offerSigningHex);
  assert.deepEqual(
    buildFreeExecutionRequest(free.quote, asked(free.input)),
    free,
  );
  assert.equal(await freeExecutionDigest(free), vector.freeDigest);
  assert.equal(hex(FREE_EXECUTION.requestDomain, free), vector.freeSigningHex);
  const built = paid({});
  assert.deepEqual(built, execution);
  assert.equal(await batchExecutionDigest(built), vector.executionDigest);
});

void test('JSON together with tools needs its own option in the signed offer', () => {
  const { input } = vector.execution;
  assert.deepEqual(requestedOptions(input), [
    'temperature',
    'json_schema',
    'json_with_tools',
  ]);
  assert.deepEqual(requestedOptions(vector.free.input), ['json_object']);
  assert.throws(() => paid({}, ['temperature', 'json_schema']), {
    code: PAID_EXECUTION_CODES.BINDING,
  });
  assert.throws(() => paid({}, ['temperature', 'json_with_tools']), {
    code: PAID_EXECUTION_CODES.BINDING,
  });
  assert.doesNotThrow(() =>
    paid({ tools: undefined }, ['temperature', 'json_schema']),
  );
  assert.deepEqual(optionValues(input.options), { temperature: 0 });
});

void test('a format that is not one of the two, or a schema that is not a JSON object, is refused', () => {
  const schema = '{"type":"object"}';
  const { quote } = vector.free;
  quote.offer.options = ['json_object', 'json_schema'];
  assert.doesNotThrow(() =>
    freeWith({ response_format: { type: 'json_schema', name: 'a', schema } }),
  );
  for (const response_format of [
    null,
    'json_object',
    {},
    { type: 'text' },
    { type: 'json_object', schema },
    { type: 'json_schema' },
    { type: 'json_schema', name: 'a' },
    { type: 'json_schema', schema },
    { type: 'json_schema', name: 'a b', schema },
    { type: 'json_schema', name: 'x'.repeat(65), schema },
    { type: 'json_schema', name: 'a', schema: {} },
    { type: 'json_schema', name: 'a', schema: '' },
    { type: 'json_schema', name: 'a', schema: '[]' },
    { type: 'json_schema', name: 'a', schema: '{"type":' },
    { type: 'json_schema', name: 'a', schema, strict: false },
    { type: 'json_schema', name: 'a', schema, description: '' },
    { type: 'json_schema', name: 'a', schema, later: 1 },
  ])
    assert.throws(
      () => freeWith({ response_format }),
      { code: FREE_EXECUTION_CODES.INVALID },
      JSON.stringify(response_format),
    );
});

void test('a schema holds at most 64 KiB and counts with the messages against the input bound', () => {
  const largest = schemaOf(TOOL_LIMITS.jsonBytes);
  const format = (schema: string) => ({
    response_format: { type: 'json_schema' as const, name: 'a', schema },
  });
  assert.doesNotThrow(() => paid({ options: format(largest) }));
  assert.throws(() => paid({ options: format(`${largest} `) }), {
    code: PAID_EXECUTION_CODES.LIMIT,
  });
  const messages: Input['messages'] = [
    { role: 'user', content: 'x'.repeat(BATCH_CHANNEL.inputBytes - 100) },
  ];
  const { tools } = vector.execution.input;
  assert.doesNotThrow(() =>
    paid({ messages, tools, options: { temperature: 0 } }),
  );
  assert.throws(
    () => paid({ messages, tools, options: format(schemaOf(99)) }),
    {
      code: PAID_EXECUTION_CODES.LIMIT,
    },
  );
});

void test('a schema with more than 128 levels is refused', () => {
  const nested = (levels: number) =>
    '{"a":'.repeat(levels) + '1' + '}'.repeat(levels);
  const listed = (levels: number) =>
    '{"a":' + '['.repeat(levels - 1) + ']'.repeat(levels - 1) + '}';
  const { quote } = vector.free;
  quote.offer.options = ['json_object', 'json_schema'];
  const send = (schema: string) =>
    freeWith({ response_format: { type: 'json_schema', name: 'a', schema } });
  for (const schema of [nested, listed]) {
    assert.doesNotThrow(() => send(schema(128)));
    for (const levels of [129, 10_000])
      assert.throws(() => send(schema(levels)), {
        code: FREE_EXECUTION_CODES.INVALID,
      });
  }
});

void test('a schema is counted as one more tool, and a request without one keeps its tools', () => {
  const { input } = vector.execution;
  const format = input.options?.response_format;
  assert.ok(format?.type === 'json_schema');
  assert.deepEqual(countedTools(input), [
    ...(input.tools ?? []),
    {
      name: format.name,
      description: format.description,
      parameters: format.schema,
    },
  ]);
  assert.equal(countedTools({ tools: input.tools }), input.tools);
  assert.equal(countedTools(vector.free.input), undefined);
});
