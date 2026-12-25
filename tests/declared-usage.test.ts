// A declared bill is bounded by bytes: no token holds less than one UTF-8 byte (ceiling) and none more than
// declaredMaxTokenBytes (floor). Pure; synthetic inputs.
import assert from 'node:assert/strict';
import test from 'node:test';

import { textTokenBounds } from '@gyblos/core/text-tokens';
import { FREE_METERING, OVERBILLED_KINDS } from '@gyblos/node/constants';
import {
  boundDeclaredUsage,
  declaredCharge,
  declaredInputAboveCeiling,
  overbilledKind,
  verifyDeclaredUsage,
} from '@gyblos/node/declared-usage';
import { DECLARED_METER } from '@gyblos/node/free-meter';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { InferenceError } from '@gyblos/protocol/inference';

const input = {
  messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hola' }],
  maxTokens: 500,
} as never;
const result = (
  inputTokens: number,
  outputTokens: number,
  text = 'respuesta',
) => ({ text, usage: { inputTokens, outputTokens } }) as never;
const refused = (run: () => unknown) =>
  assert.throws(run, (error) => error instanceof InferenceError);

void test('a usage within the byte bounds is accepted as declared', () => {
  assert.deepEqual(verifyDeclaredUsage(input, result(3, 2)), {
    inputTokens: 3,
    outputTokens: 2,
  });
});

void test('input above the conversation bytes plus the template allowance is refused', () => {
  const ceiling = 'hola'.length + FREE_METERING.declaredTemplateTokens;
  assert.ok(verifyDeclaredUsage(input, result(ceiling, 2)));
  refused(() => verifyDeclaredUsage(input, result(ceiling + 1, 2)));
  refused(() => verifyDeclaredUsage(input, result(0, 2)));
});

void test('output above the delivered bytes plus one allowance, or past maxTokens, is refused', () => {
  const ceiling = 'respuesta'.length + FREE_METERING.declaredTemplateTokens;
  assert.ok(verifyDeclaredUsage(input, result(3, ceiling)));
  refused(() => verifyDeclaredUsage(input, result(3, ceiling + 1)));
  const long = 'x'.repeat(2000);
  refused(() => verifyDeclaredUsage(input, result(3, 501, long)));
});

void test('output below the delivered text floor is refused', () => {
  const text = 'y'.repeat(FREE_METERING.declaredMaxTokenBytes * 3);
  assert.ok(verifyDeclaredUsage(input, result(3, 3, text)));
  refused(() => verifyDeclaredUsage(input, result(3, 2, text)));
});

void test('non-integer or negative counts are refused', () => {
  refused(() => verifyDeclaredUsage(input, result(3.5, 2)));
  refused(() => verifyDeclaredUsage(input, result(3, -1)));
});

void test('each tool call gets its own allowance in the output bound', () => {
  const calls = [
    { id: 'a', name: 'f', arguments: '{}' },
    { id: 'b', name: 'f', arguments: '{}' },
  ];
  const tooled = {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hola' }],
    tools: [{ name: 'f', parameters: '{}' }],
    maxTokens: 500,
  } as never;
  const delivered = 'f{}f{}'.length;
  const ceiling = delivered + FREE_METERING.declaredTemplateTokens * 3;
  const tooledResult = (outputTokens: number) =>
    ({
      text: '',
      toolCalls: calls,
      usage: { inputTokens: 3, outputTokens },
    }) as never;
  assert.ok(verifyDeclaredUsage(tooled, tooledResult(ceiling)));
  refused(() => verifyDeclaredUsage(tooled, tooledResult(ceiling + 1)));
});

void test('the seller holds a provider count to what the buyer believes, and the charge to maxAtomic', () => {
  const bounded = boundDeclaredUsage(input, result(10_000, 10_000));
  assert.deepEqual(bounded, {
    inputTokens: 'hola'.length + FREE_METERING.declaredTemplateTokens,
    outputTokens:
      textTokenBounds('respuesta').credible +
      FREE_METERING.declaredTemplateTokens,
  });
  assert.deepEqual(
    verifyDeclaredUsage(input, {
      ...(result(0, 0) as object),
      usage: bounded,
    } as never),
    bounded,
  );
  const prices = {
    inputAtomicPerMtok: '1000000',
    outputAtomicPerMtok: '1000000',
  };
  assert.equal(
    declaredCharge(bounded, { prices, maxAtomic: '1000' }),
    String(bounded.inputTokens + bounded.outputTokens),
  );
  assert.equal(declaredCharge(bounded, { prices, maxAtomic: '5' }), '5');
});

void test('a delivery whose byte floor exceeds maxTokens has no billable usage', () => {
  // The tool call needs more tokens than the request allows even at declaredMaxTokenBytes per token, so
  // no bill inside the bounds exists, not even one at the cap: the seller reports an invalid response.
  const capped = {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hola' }],
    tools: [{ name: 'f', parameters: '{}' }],
    maxTokens: 100,
  } as never;
  const oversized = {
    text: '',
    toolCalls: [
      {
        id: 'a',
        name: 'f',
        arguments: 'z'.repeat(FREE_METERING.declaredMaxTokenBytes * 101),
      },
    ],
    usage: { inputTokens: 3, outputTokens: 100 },
  } as never;
  assert.equal(boundDeclaredUsage(capped, oversized), undefined);
  refused(() => verifyDeclaredUsage(capped, oversized));
});

const prompt = [{ role: FREE_CHAT_ROLES.USER, content: 'hola' }];

const ANSWER = 'The seller sent the whole answer in one piece. '.repeat(20);
const credible =
  textTokenBounds(ANSWER).credible + FREE_METERING.declaredTemplateTokens;

void test('a declared output up to the credible count of its text is not inflated', () => {
  assert.equal(
    overbilledKind(
      input,
      { inputTokens: 3, outputTokens: credible },
      result(3, 2, ANSWER),
    ),
    undefined,
  );
});

void test('a declared output above the credible count of its text is inflated', () => {
  assert.equal(
    overbilledKind(
      input,
      { inputTokens: 3, outputTokens: credible + 1 },
      result(3, 2, ANSWER),
    ),
    OVERBILLED_KINDS.INFLATED,
  );
});

void test('a digit-dense earlier turn from another seller is accepted as the honest input count', () => {
  const conversation = {
    messages: [
      { role: FREE_CHAT_ROLES.USER, content: 'hola' },
      { role: FREE_CHAT_ROLES.ASSISTANT, content: '9'.repeat(900) },
      { role: FREE_CHAT_ROLES.USER, content: 'hola' },
    ],
    maxTokens: 500,
  } as never;
  const usage = { inputTokens: 908, outputTokens: 2 };
  assert.deepEqual(
    verifyDeclaredUsage(conversation, result(908, 2, 'respuesta')),
    usage,
  );
});

void test('the input ceiling counts the template allowance per message', () => {
  const two = [...prompt, { role: FREE_CHAT_ROLES.USER, content: 'mundo' }];
  const ceiling = DECLARED_METER.chat(two, undefined);
  assert.equal(
    ceiling,
    'holamundo'.length + FREE_METERING.declaredTemplateTokens * 2,
  );
  assert.deepEqual(
    verifyDeclaredUsage(
      { messages: two, maxTokens: 500 } as never,
      result(ceiling, 2, 'respuesta'),
    ),
    { inputTokens: ceiling, outputTokens: 2 },
  );
});

void test('the input ceiling counts each tool definition', () => {
  const tools = [{ name: 'f', parameters: '{}' }] as never;
  const withTools = DECLARED_METER.chat(prompt, tools);
  assert.ok(withTools > DECLARED_METER.chat(prompt, undefined));
  assert.deepEqual(
    verifyDeclaredUsage(
      { messages: prompt, tools, maxTokens: 500 } as never,
      result(withTools, 2, 'respuesta'),
    ),
    { inputTokens: withTools, outputTokens: 2 },
  );
});

void test('a short prompt whose provider template counts 60 input tokens is accepted as declared', () => {
  const usage = { inputTokens: 60, outputTokens: 2 };
  assert.deepEqual(
    verifyDeclaredUsage(input, result(60, 2, 'respuesta')),
    usage,
  );
});

void test('a 92-byte answer counted at 100 tokens is not inflated: the template allowance bounds short answers', () => {
  assert.equal(
    overbilledKind(
      input,
      { inputTokens: 7, outputTokens: 100 },
      result(7, 100, 'x'.repeat(92)),
    ),
    undefined,
  );
});

void test('the input ceiling counts a multi-byte prompt in UTF-8 bytes, not characters', () => {
  const text = 'ñ'.repeat(10);
  const multibyte = [{ role: FREE_CHAT_ROLES.USER, content: text }];
  const ceiling = DECLARED_METER.chat(multibyte, undefined);
  assert.equal(
    ceiling,
    new TextEncoder().encode(text).length +
      FREE_METERING.declaredTemplateTokens,
  );
  assert.deepEqual(
    verifyDeclaredUsage(
      { messages: multibyte, maxTokens: 500 } as never,
      result(ceiling, 2, 'respuesta'),
    ),
    { inputTokens: ceiling, outputTokens: 2 },
  );
});

void test('streamed reasoning is delivered output: an honest declared count is accepted and not reported as overbilled', () => {
  const honest = {
    text: 'a'.repeat(300),
    reasoning: 'z'.repeat(400),
    usage: { inputTokens: 3, outputTokens: 300 },
  } as never;
  const usage = verifyDeclaredUsage(input, honest);
  assert.equal(overbilledKind(input, usage, honest), undefined);
});

void test('the seller keeps a declared count that includes streamed reasoning, within the bounds', () => {
  assert.deepEqual(
    boundDeclaredUsage(input, {
      text: 'respuesta',
      reasoning: 'z'.repeat(400),
      usage: { inputTokens: 3, outputTokens: 110 },
    } as never),
    { inputTokens: 3, outputTokens: 110 },
  );
});

void test('the seller bills delivered reasoning, and leaves out the reasoning it did not deliver', () => {
  const usage = { inputTokens: 3, outputTokens: 110, reasoningTokens: 107 };
  const reasoning = 'z'.repeat(400);
  assert.deepEqual(
    boundDeclaredUsage(input, { text: 'respuesta', reasoning, usage }),
    usage,
  );
  assert.deepEqual(boundDeclaredUsage(input, { text: 'respuesta', usage }), {
    inputTokens: 3,
    outputTokens: 3,
  });
});

void test('reasoning a provider reports outside its output count does not take the delivered text off the bill', () => {
  const { likely } = textTokenBounds(ANSWER);
  const usage = { inputTokens: 3, outputTokens: likely, reasoningTokens: 150 };
  assert.deepEqual(boundDeclaredUsage(input, { text: ANSWER, usage }), {
    inputTokens: 3,
    outputTokens: likely,
  });
});

void test('a reported reasoning token count within the output count is kept in the verified usage', () => {
  const honest = {
    text: 'respuesta',
    reasoning: 'z'.repeat(400),
    usage: { inputTokens: 3, outputTokens: 110, reasoningTokens: 100 },
  } as never;
  assert.deepEqual(verifyDeclaredUsage(input, honest), {
    inputTokens: 3,
    outputTokens: 110,
    reasoningTokens: 100,
  });
});

void test('a reasoning count above the output it sits in is dropped from the bill, not refused', () => {
  assert.deepEqual(
    boundDeclaredUsage(input, {
      text: 'respuesta',
      usage: { inputTokens: 3, outputTokens: 50, reasoningTokens: 60 },
    } as never),
    { inputTokens: 3, outputTokens: 50 },
  );
});

void test('a declared free reasoning count above the output is not kept', () => {
  assert.deepEqual(
    DECLARED_METER.usage(
      'answer',
      { inputTokens: 9, outputTokens: 3, reasoningTokens: 500 } as never,
      9,
    ),
    { inputTokens: 9, outputTokens: 3 },
  );
});

void test('declaredInputAboveCeiling is false at or below the input ceiling', () => {
  const ceiling = DECLARED_METER.chat(prompt, undefined);
  assert.equal(declaredInputAboveCeiling(input, result(ceiling, 2)), false);
  assert.equal(declaredInputAboveCeiling(input, result(3, 2)), false);
});

void test('declaredInputAboveCeiling is true above the input ceiling', () => {
  const ceiling = DECLARED_METER.chat(prompt, undefined);
  assert.equal(declaredInputAboveCeiling(input, result(ceiling + 1, 2)), true);
});

void test('declaredInputAboveCeiling is false for a malformed input count', () => {
  assert.equal(declaredInputAboveCeiling(input, result(0, 2)), false);
  assert.equal(declaredInputAboveCeiling(input, result(-1, 2)), false);
  assert.equal(declaredInputAboveCeiling(input, result(3.5, 2)), false);
});

void test('declaredInputAboveCeiling counts the template allowance per message', () => {
  const two = [
    { role: FREE_CHAT_ROLES.USER, content: 'hola' },
    { role: FREE_CHAT_ROLES.USER, content: 'mundo' },
  ];
  const withTwo = { messages: two, maxTokens: 500 } as never;
  const ceiling = DECLARED_METER.chat(two, undefined);
  assert.equal(declaredInputAboveCeiling(withTwo, result(ceiling, 2)), false);
  assert.equal(
    declaredInputAboveCeiling(withTwo, result(ceiling + 1, 2)),
    true,
  );
});
