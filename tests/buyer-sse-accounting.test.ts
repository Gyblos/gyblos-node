import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ENGINE_DONE_REASONS,
  FREE_EXECUTION,
} from '@gyblos/protocol/constants';

import { operatorFetch } from './support/buyer-http-auth';
import { host, MODEL, post } from './support/buyer-responses';

void test('streaming size accounting scans each fragment once, not the whole prefix per delta', async () => {
  const fragments = 20;
  const size = 500;
  const piece = 'x'.repeat(size);
  const seen: never[] = [];
  const server = await host(async (onDelta) => {
    for (let index = 0; index < fragments; index += 1) await onDelta(piece);
    return {
      text: piece.repeat(fragments),
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: ENGINE_DONE_REASONS.STOP,
    };
  }, seen);
  const original = Buffer.byteLength;
  let scanned = 0;
  Buffer.byteLength = ((value: unknown, ...rest: unknown[]) => {
    if (
      typeof value === 'string' &&
      value.length > size / 2 &&
      /^x+$/.test(value)
    )
      scanned += value.length;
    return (original as (...args: unknown[]) => number).call(
      Buffer,
      value,
      ...rest,
    );
  }) as typeof Buffer.byteLength;
  try {
    const response = await post(server.url, {
      model: MODEL,
      input: 'synthetic',
      stream: true,
    });
    assert.equal(response.status, 200);
    await response.text();
  } finally {
    Buffer.byteLength = original;
    await server.close();
  }
  assert.ok(scanned > 0, 'streaming path was not exercised');
  assert.ok(
    scanned <= size * fragments * 2,
    `scanned ${scanned} bytes, expected at most ${size * fragments * 2}`,
  );
});

void test('a stop sequence splitting surrogate pairs does not falsely reject output exactly at the byte cap', async () => {
  const emoji = '\u{1F600}';
  const out = emoji.repeat(FREE_EXECUTION.outputBytes / 4);
  const seen: never[] = [];
  const server = await host(async (onDelta) => {
    await onDelta(out);
    return {
      text: out,
      usage: { inputTokens: 1, outputTokens: 1 },
      finishReason: ENGINE_DONE_REASONS.STOP,
    };
  }, seen);
  try {
    const response = await operatorFetch(server.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        messages: [{ role: 'user', content: 'synthetic' }],
        max_tokens: 128,
        stream: true,
        stop: 'zz',
      }),
    });
    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.equal(stream.includes('TOO_LARGE'), false, stream.slice(-600));
  } finally {
    await server.close();
  }
});
