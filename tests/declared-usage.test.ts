// A declared bill is bounded by bytes: no token holds less than one UTF-8 byte (ceiling) and none more than
// declaredMaxTokenBytes (floor). Pure; synthetic inputs.
import assert from 'node:assert/strict';
import test from 'node:test';

import { DECLARED_ESTIMATE } from '@gyblos/core/constants';
import { DECLARED_OVERBILL, FREE_METERING } from '@gyblos/node/constants';
import {
  boundDeclaredUsage,
  declaredCharge,
  declaredInflated,
  declaredUsageEstimate,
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

void test('the seller holds a provider count to the same bounds, and the charge to maxAtomic', () => {
  const bounded = boundDeclaredUsage(input, result(10_000, 10_000));
  assert.deepEqual(bounded, {
    inputTokens: 'hola'.length + FREE_METERING.declaredTemplateTokens,
    outputTokens: 'respuesta'.length + FREE_METERING.declaredTemplateTokens,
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

void test('a declared count up to the margin above the estimate is not inflated', () => {
  const estimate = declaredUsageEstimate(input, result(3, 2, 'z'.repeat(400)));
  const limit = (count: number) => count * DECLARED_OVERBILL.maxRatio;
  assert.equal(
    declaredInflated(
      {
        inputTokens: limit(estimate.inputTokens),
        outputTokens: limit(estimate.outputTokens),
      },
      estimate,
    ),
    false,
  );
});

void test('a declared count above the margin on input or output is inflated', () => {
  const estimate = declaredUsageEstimate(input, result(3, 2, 'z'.repeat(400)));
  const limit = (count: number) => count * DECLARED_OVERBILL.maxRatio;
  assert.equal(
    declaredInflated(
      {
        inputTokens: estimate.inputTokens,
        outputTokens: limit(estimate.outputTokens) + 1,
      },
      estimate,
    ),
    true,
  );
  assert.equal(
    declaredInflated(
      {
        inputTokens: limit(estimate.inputTokens) + 1,
        outputTokens: estimate.outputTokens,
      },
      estimate,
    ),
    true,
  );
});

void test('the estimate counts one token per four UTF-8 bytes plus a template allowance per message and answer', () => {
  const estimate = declaredUsageEstimate(input, result(3, 2, 'z'.repeat(400)));
  assert.equal(
    estimate.outputTokens,
    Math.ceil(400 / DECLARED_ESTIMATE.bytesPerToken) +
      FREE_METERING.declaredTemplateTokens * 1,
  );
  assert.equal(
    estimate.inputTokens,
    Math.ceil('hola'.length / DECLARED_ESTIMATE.bytesPerToken) +
      FREE_METERING.declaredTemplateTokens,
  );
});

void test('the estimate allows a template per message in the input, and per answer and tool call in the output', () => {
  const two = {
    messages: [
      { role: FREE_CHAT_ROLES.USER, content: 'hola' },
      { role: FREE_CHAT_ROLES.USER, content: 'mundo' },
    ],
    maxTokens: 500,
  } as never;
  const estimate = declaredUsageEstimate(two, result(3, 2, 'z'.repeat(400)));
  assert.equal(
    estimate.inputTokens,
    Math.ceil(
      ('hola'.length + 'mundo'.length) / DECLARED_ESTIMATE.bytesPerToken,
    ) +
      FREE_METERING.declaredTemplateTokens * 2,
  );
});

void test('the estimate counts each tool call name and arguments in the answer, with its own allowance', () => {
  const calls = [
    { id: 'a', name: 'f', arguments: '{}' },
    { id: 'b', name: 'g', arguments: '{"x":1}' },
  ];
  const tooled = {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'hola' }],
    tools: [{ name: 'f', parameters: '{}' }],
    maxTokens: 500,
  } as never;
  const estimate = declaredUsageEstimate(tooled, {
    text: '',
    toolCalls: calls,
  } as never);
  assert.equal(
    estimate.outputTokens,
    Math.ceil('f{}g{"x":1}'.length / DECLARED_ESTIMATE.bytesPerToken) +
      FREE_METERING.declaredTemplateTokens * 3,
  );
});

void test('a short prompt whose provider template counts 60 input tokens is accepted and not inflated', () => {
  const usage = { inputTokens: 60, outputTokens: 2 };
  assert.deepEqual(
    verifyDeclaredUsage(input, result(60, 2, 'respuesta')),
    usage,
  );
  const estimate = declaredUsageEstimate(input, result(60, 2, 'respuesta'));
  assert.equal(declaredInflated(usage, estimate), false);
});

void test('a 92-byte answer counted at 100 tokens is not inflated: the template allowance bounds short answers', () => {
  const estimate = declaredUsageEstimate(input, result(7, 100, 'x'.repeat(92)));
  assert.equal(
    declaredInflated({ inputTokens: 7, outputTokens: 100 }, estimate),
    false,
  );
});

void test('the estimate counts a multi-byte prompt in UTF-8 bytes, not characters', () => {
  const text = 'ñ'.repeat(10);
  const multibyte = {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: text }],
    maxTokens: 500,
  } as never;
  const estimate = declaredUsageEstimate(multibyte, result(3, 2, 'respuesta'));
  assert.equal(
    estimate.inputTokens,
    Math.ceil(
      new TextEncoder().encode(text).length / DECLARED_ESTIMATE.bytesPerToken,
    ) + FREE_METERING.declaredTemplateTokens,
  );
  assert.notEqual(
    estimate.inputTokens,
    Math.ceil(text.length / DECLARED_ESTIMATE.bytesPerToken) +
      FREE_METERING.declaredTemplateTokens,
  );
});

void test('a digit-dense earlier turn from another seller does not flag the honest input count', () => {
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
  const estimate = declaredUsageEstimate(
    conversation,
    result(908, 2, 'respuesta'),
  );
  assert.equal(declaredInflated(usage, estimate), false);
});

void test('a declared input above the byte ceiling is flagged as overbilled', () => {
  const messages = [{ role: FREE_CHAT_ROLES.USER, content: 'hola' }];
  const ceiling = DECLARED_METER.chat(messages, undefined);
  const usage = { inputTokens: ceiling + 1, outputTokens: 2 };
  const estimate = declaredUsageEstimate(
    input,
    result(ceiling + 1, 2, 'respuesta'),
  );
  assert.equal(declaredInflated(usage, estimate), true);
});
