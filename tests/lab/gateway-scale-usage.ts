import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import type { Counts } from '@gyblos/gateway/usage';

import { within } from '../support/test-deadline';

type Row = Record<string, unknown>;
export interface CampaignCharge {
  account: number;
  cost: number;
}

export function checkCharges(
  charges: CampaignCharge[],
  claims: Row[],
  reservations: Row[],
) {
  assert.equal(claims.length, charges.length);
  assert.equal(reservations.length, charges.length);
  assert.equal(
    new Set(reservations.map((r) => r.grant_id)).size,
    charges.length,
  );
  const matched = new Set<string>();
  for (const { account, cost } of charges) {
    const grant = claims.find(
      (row) => row.github_user_id === account,
    )?.grant_id;
    assert.ok(typeof grant === 'string' && grant.length > 0);
    const reservation = reservations.find((row) => row.grant_id === grant);
    assert.ok(reservation);
    assert.equal(reservation.actual_usd_micros, cost);
    matched.add(grant);
  }
  assert.equal(matched.size, charges.length);
}

export function campaignCache(entries: Counts[]) {
  let reads = 0;
  let requests = 0;
  let input = 0;
  for (const row of entries) {
    if (row.cachedInputTokens === undefined) continue;
    requests++;
    reads += row.cachedInputTokens;
    input += row.input;
  }
  return {
    cachedInputTokens: requests ? reads : null,
    cacheReportedRequests: requests,
    cacheReportedInputTokens: requests ? input : null,
  };
}

interface Observation {
  input: number;
  output: number;
  cached: number | null;
}
export function pricedUsage(
  { input, output, cached }: Observation,
  stopped: boolean,
) {
  assert.ok(Number.isSafeInteger(input) && input >= 0 && input <= 4096);
  assert.ok(Number.isSafeInteger(output) && output >= 1 && output <= 1024);
  assert.ok(
    cached === null ||
      (Number.isSafeInteger(cached) && cached >= 0 && cached <= input),
  );
  const cost = Math.ceil((input * 60_000 + output * 600_000) / 945_000);
  const approved = Math.ceil((input * 62_400 + output * 624_000) / 1_000_000);
  return { input, output, cached, cost, approved, stopped };
}
export type Priced = ReturnType<typeof pricedUsage>;
export function scaleTotals(entries: Iterable<Priced>, stopped?: boolean) {
  const total = {
    input: 0,
    output: 0,
    cached: 0,
    measured: 0,
    spending: 0,
    approved: 0,
  };
  for (const row of entries) {
    if (stopped !== undefined && row.stopped !== stopped) continue;
    total.input += row.input;
    total.output += row.output;
    total.cached += row.cached ?? 0;
    if (row.cached !== null) total.measured++;
    total.spending += row.cost;
    total.approved += row.approved;
  }
  return { ...total, cached: total.measured ? total.cached : null };
}

export function sampleUsage(index: number) {
  const input = 25;
  const output = 100 + index;
  const cached = index % input;
  return { input, output, cached };
}

export async function controlledStream(
  req: Request,
  release: Promise<void>,
  timeout: number,
) {
  const id = req.headers.get('x-request-id');
  const body: unknown = await req.json();
  assert.ok(id && record(body) && body.stream && Array.isArray(body.messages));
  const row: unknown = body.messages[0];
  assert.ok(record(row));
  const { input, output, cached } = sampleUsage(Number(row.content));
  const encoder = new TextEncoder();
  const event = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
  const delta = { content: 'token-' + id };
  const tail = {
    choices: [{ delta: {}, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens: input + output,
      prompt_tokens_details: { cached_tokens: cached },
    },
  };
  const stream = new ReadableStream<Uint8Array>({
    start(out) {
      out.enqueue(encoder.encode(event({ choices: [{ delta }] })));
    },
    async pull(out) {
      await within(release, timeout);
      out.enqueue(encoder.encode(event(tail) + 'data: [DONE]\n\n'));
      out.close();
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream' },
  });
}

export function reportUsage(
  t: TestContext,
  profile: string | undefined,
  charges: Map<string, Priced>,
) {
  const totals = scaleTotals(charges.values());
  const recovered = scaleTotals(charges.values(), true);
  if (profile === undefined) {
    assert.deepEqual(totals, {
      input: 25_000,
      output: 149_500,
      cached: 12_000,
      measured: 1000,
      spending: 97_000,
      approved: 95_350,
    });
    assert.deepEqual(recovered, {
      input: 500,
      output: 2190,
      cached: 190,
      measured: 20,
      spending: 1432,
      approved: 1407,
    });
  }
  t.diagnostic(
    JSON.stringify({ profile: profile ?? 'controlled', ...totals, recovered }),
  );
  return totals;
}
