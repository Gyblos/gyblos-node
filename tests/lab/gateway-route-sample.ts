import assert from 'node:assert/strict';

import { record } from '@gyblos/gateway/contract';
import { StreamMeter } from '@gyblos/gateway/usage';
import {
  DIAGNOSTIC_STEP_CODES,
  REQUEST_TIMING_PHASES,
} from '@gyblos/runtime/constants';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

export async function measureRoute(
  send: () => Response | Promise<Response>,
  count: (content: string) => number,
  now = () => performance.now(),
) {
  const start = now();
  const response = await send();
  const headersMs = now() - start;
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get('content-type') ?? '',
    /^text\/event-stream/,
  );
  assert.ok(response.body);
  const meter = new StreamMeter();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let first: number | undefined;
  let fragment = '';
  let text = '';
  for await (const bytes of response.body) {
    const seen = now() - start;
    meter.add(decoder.decode(bytes, { stream: true }), (frame) => {
      assert.equal(meter.tokens, null);
      const choice: unknown = Array.isArray(frame.choices)
        ? frame.choices[0]
        : undefined;
      if (record(choice) && record(choice.delta)) {
        const chunk = choice.delta.content;
        if (typeof chunk === 'string' && chunk) {
          first ??= seen;
          fragment ||= chunk;
          text += chunk;
        }
      }
      return frame;
    });
  }
  const end = now() - start;
  decoder.decode();
  assert.ok(meter.done && !meter.failed && meter.tokens);
  assert.ok(first !== undefined && first >= headersMs && end >= first);
  const tokens = count(text);
  assert.equal(tokens, meter.tokens.output);
  return {
    headersMs,
    first,
    end,
    tokens,
    firstChunkTokens: count(fragment),
    inputTokens: meter.tokens.input,
  };
}

export function takeBuyerTiming(timings: DiagnosticTiming[]) {
  assert.equal(timings.length, 1);
  const timing = timings.shift();
  assert.ok(timing && timing.firstTextMs !== undefined);
  const { firstTextMs, totalMs, steps } = timing;
  const opens = steps.filter(
    (step) => step.phase === REQUEST_TIMING_PHASES.CHANNEL_OPEN,
  );
  assert.equal(opens.length, 1);
  const [open] = opens;
  assert.ok(open && open.code === DIAGNOSTIC_STEP_CODES.OK);
  assert.ok(Number.isSafeInteger(firstTextMs) && Number.isSafeInteger(totalMs));
  assert.ok(
    open.durationMs >= 0 &&
      open.durationMs <= firstTextMs &&
      firstTextMs <= totalMs,
  );
  return timing;
}
