import assert from 'node:assert/strict';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { record } from '@gyblos/gateway/contract';
import { StreamMeter } from '@gyblos/gateway/usage';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import {
  DIAGNOSTIC_STEP_CODES,
  REQUEST_TIMING_PHASES,
} from '@gyblos/runtime/constants';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

import type { managedGateway } from '../support/gateway-managed';

export const directFirstByTurn = Array.from(
  { length: 21 },
  (_, index) => index % 2 === 0,
);

export async function checkRouteCaptures(
  gateway: Awaited<ReturnType<typeof managedGateway>>,
  requestIds: string[],
  credits: number,
  atomic: number,
) {
  const captures = gateway.db.raw
    .prepare(
      "SELECT l.ref,l.amount,m.cost,m.approved FROM credit_ledger l LEFT JOIN managed_calls m ON m.id=l.ref AND m.owner=l.owner AND m.resolved IS NOT NULL WHERE l.kind='capture'",
    )
    .all();
  assert.equal(captures.length, requestIds.length);
  const pending = new Set(requestIds);
  assert.equal(pending.size, requestIds.length);
  for (const row of captures) {
    assert.ok(typeof row.ref === 'string' && pending.delete(row.ref));
    assert.equal(row.amount, credits);
    assert.equal(row.cost, credits);
    assert.equal(row.approved, String(atomic));
  }
  assert.equal(pending.size, 0);
  assert.equal((await gateway.balance()).heldMicros, 0);
  return credits * captures.length;
}

export async function measureRoute(
  send: () => Response | Promise<Response>,
  count: (content: string) => number,
  now = () => performance.now(),
  prefixMeter?: ChatTokenizer,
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
  let prefixTokens: number | undefined;
  if (prefixMeter) {
    const target = BATCH_SESSION_DEFAULTS.firstWindowBlockTargetTokens;
    const stable = prefixMeter.stablePrefix?.(text, target);
    assert.ok(stable && stable.tokens >= target);
    assert.ok(text[stable.characters] === ' ' && fragment.length < text.length);
    assert.ok(text.slice(0, stable.characters + 1) === fragment);
    prefixTokens = stable.tokens;
  }
  const requestId = response.headers.get('x-request-id');
  return {
    ...(requestId && { requestId }),
    headersMs,
    first,
    end,
    tokens,
    firstChunkTokens: count(fragment),
    ...(prefixTokens !== undefined && { prefixTokens }),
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
