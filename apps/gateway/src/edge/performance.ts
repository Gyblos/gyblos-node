import { z } from 'zod/mini';

import {
  LIMITS,
  OBSERVATION,
  PLAYGROUND,
  PROVIDERS,
  RESULT,
} from '../constants';
import {
  distribution,
  percentiles,
  performanceReport,
  type Breakdown,
} from '../performance';
import type { GatewayEnv } from './types';

const maybe = z.nullable(z.number());
const sample = z.object({
  started: z.number(),
  provider: z.string(),
  model: z.string(),
  keyId: z.string(),
  name: z.nullable(z.string()),
  seller: z.nullable(z.string()),
  transport: z.nullable(z.string()),
  status: z.enum(RESULT),
  review: z.number(),
  streamed: maybe,
  finalized: maybe,
  first: maybe,
  text: maybe,
  reasoning: maybe,
  tool: maybe,
  duration: maybe,
  tps: maybe,
  cached: maybe,
  reasoningTokens: maybe,
});
type Sample = z.infer<typeof sample>;
function successful(row: Sample) {
  return row.status === RESULT.OK && row.finalized === 1;
}
function measured(rows: Sample[]) {
  return rows.filter((row) => successful(row) && row.streamed === 1);
}
function total(values: (number | null)[]) {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
}
function summarize(rows: Sample[]): Breakdown {
  const ok = rows.filter(successful);
  const streams = measured(rows);
  const interrupted = rows.filter((row) => row.status === RESULT.INTERRUPTED);
  const cancelled = rows.filter((row) => row.status === RESULT.CANCELLED);
  return {
    total: rows.length,
    success: ok.length,
    missing: rows.filter((row) => row.finalized === null).length,
    incomplete: rows.filter(
      (row) => row.finalized === 0 || row.status === RESULT.RUNNING,
    ).length,
    review: rows.filter((row) => row.review === 1).length,
    errors: rows.filter((row) => row.status === RESULT.ERROR).length,
    cancelled: cancelled.length,
    interrupted: interrupted.length,
    beforeOutput: cancelled.filter(
      (row) => row.streamed === 1 && row.first === null,
    ).length,
    first: percentiles(streams.map((row) => row.first)),
    text: percentiles(streams.map((row) => row.text)),
    reasoning: percentiles(streams.map((row) => row.reasoning)),
    tool: percentiles(streams.map((row) => row.tool)),
    duration: percentiles(ok.map((row) => row.duration)),
    tps: percentiles(streams.map((row) => row.tps)),
    interruptedFirst: percentiles(
      interrupted.filter((row) => row.streamed === 1).map((row) => row.first),
    ),
    cancelledFirst: percentiles(
      cancelled.filter((row) => row.streamed === 1).map((row) => row.first),
    ),
    cached: total(ok.map((row) => row.cached)),
    reasoningTokens: total(ok.map((row) => row.reasoningTokens)),
  };
}
function segments(rows: Sample[]) {
  const groups = new Map<string, Sample[]>();
  const keys = new Map<string, number>();
  const sellers = new Map<string, number>();
  function ordinal(index: Map<string, number>, id: string) {
    if (!index.has(id)) index.set(id, index.size + 1);
    return index.get(id);
  }
  function add(label: string, row: Sample) {
    const current = groups.get(label) ?? [];
    current.push(row);
    groups.set(label, current);
  }
  for (const row of rows) {
    add('Model · ' + row.provider + '/' + row.model, row);
    add('Provider · ' + row.provider, row);
    add(row.keyId === PLAYGROUND ? 'Playground' : 'External API', row);
    if (row.keyId !== PLAYGROUND)
      add(
        'Key ' + ordinal(keys, row.keyId) + ' · ' + (row.name ?? 'Deleted'),
        row,
      );
    if (row.seller)
      add(
        'Seller ' + ordinal(sellers, row.seller) + ' · ' + row.transport,
        row,
      );
    if (row.transport) add('Transport · ' + row.transport, row);
    add(
      row.provider === PROVIDERS.MANAGED
        ? 'Credits'
        : row.provider === PROVIDERS.GYBLOS
          ? 'Network · free or welcome'
          : 'BYOK',
      row,
    );
  }
  const ordered = [...groups].sort(
    (left, right) => right[1].length - left[1].length,
  );
  return {
    truncated: ordered.length > OBSERVATION.groups,
    groups: ordered
      .slice(0, OBSERVATION.groups)
      .map(([label, group]) => ({ label, metrics: summarize(group) })),
  };
}
export async function performanceFor(
  bindings: GatewayEnv,
  owner: string,
  from: number,
  until: number,
) {
  const [observations, access] = await bindings.DB.batch([
    bindings.DB.prepare(
      `SELECT r.started,r.provider,r.model,r.key_id AS keyId,k.name,m.seller,m.transport,
 CASE WHEN m.review<=? AND m.resolved IS NULL THEN 1 ELSE 0 END AS review,
 r.status,t.streamed,t.finalized,t.duration,t.first_output AS first,t.first_text AS text,
 t.first_reasoning AS reasoning,t.first_tool AS tool,t.milli_tps/1000.0 AS tps,t.cached,t.reasoning_tokens AS reasoningTokens
 FROM requests r LEFT JOIN inference_timings t ON t.id=r.id AND t.version=?
 LEFT JOIN apikey k ON k.reference_id=r.owner AND k.id=r.key_id
 LEFT JOIN managed_calls m ON m.id=r.id AND m.owner=r.owner AND m.key_id=r.key_id
 WHERE r.owner=? AND r.started>=? AND r.started<=? AND (r.provider<>? OR m.id IS NOT NULL) ORDER BY r.started,r.id LIMIT ?`,
    ).bind(
      until,
      OBSERVATION.version,
      owner,
      from,
      until,
      PROVIDERS.MANAGED,
      LIMITS.month * LIMITS.accountDaily + 1,
    ),
    bindings.DB.prepare(
      'SELECT kind,code,SUM(total) AS total FROM inference_access WHERE owner=? AND day>=? AND day<=? GROUP BY kind,code',
    ).bind(owner, from, until),
  ]);
  const rows = z.array(sample).parse(observations?.results);
  if (rows.length > LIMITS.month * LIMITS.accountDaily) return null;
  return performanceReport.parse({
    version: OBSERVATION.version,
    overall: summarize(rows),
    ...segments(rows),
    access: access?.results,
    firstOutput: distribution(measured(rows)),
  });
}
