import { z } from 'zod/mini';

import {
  FUNDING,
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

export const cachedInput =
  'CASE WHEN m.id IS NULL THEN r.cached_input ELSE m.cached_input END';
const maybe = z.nullable(z.number());
const sample = z.object({
  id: z.string(),
  started: z.number(),
  provider: z.string(),
  funding: z.nullable(z.enum(FUNDING)),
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
function samples() {
  const first: (number | null)[] = [];
  const text: (number | null)[] = [];
  const reasoning: (number | null)[] = [];
  const tool: (number | null)[] = [];
  const duration: (number | null)[] = [];
  const tps: (number | null)[] = [];
  const interruptedFirst: (number | null)[] = [];
  const cancelledFirst: (number | null)[] = [];
  let cached: number | null = null;
  let reasoningTokens: number | null = null;
  const totals = {
    total: 0,
    success: 0,
    missing: 0,
    incomplete: 0,
    review: 0,
    errors: 0,
    cancelled: 0,
    interrupted: 0,
    beforeOutput: 0,
  };
  function record(row: Sample) {
    totals.total++;
    if (row.finalized === null) totals.missing++;
    if (row.finalized === 0 || row.status === RESULT.RUNNING)
      totals.incomplete++;
    if (row.review === 1) totals.review++;
    if (row.status === RESULT.ERROR) totals.errors++;
    if (row.status === RESULT.INTERRUPTED) {
      totals.interrupted++;
      if (row.streamed === 1) interruptedFirst.push(row.first);
    }
    if (row.status === RESULT.CANCELLED) {
      totals.cancelled++;
      if (row.streamed === 1) {
        if (row.first === null) totals.beforeOutput++;
        cancelledFirst.push(row.first);
      }
    }
    if (!successful(row)) return;
    totals.success++;
    duration.push(row.duration);
    if (row.cached !== null) cached = (cached ?? 0) + row.cached;
    if (row.reasoningTokens !== null)
      reasoningTokens = (reasoningTokens ?? 0) + row.reasoningTokens;
    if (row.streamed !== 1) return;
    first.push(row.first);
    text.push(row.text);
    reasoning.push(row.reasoning);
    tool.push(row.tool);
    tps.push(row.tps);
  }
  function summarize(): Breakdown {
    return {
      ...totals,
      cached,
      reasoningTokens,
      first: percentiles(first),
      text: percentiles(text),
      reasoning: percentiles(reasoning),
      tool: percentiles(tool),
      duration: percentiles(duration),
      tps: percentiles(tps),
      interruptedFirst: percentiles(interruptedFirst),
      cancelledFirst: percentiles(cancelledFirst),
    };
  }
  return { totals, record, summarize };
}
function segments() {
  const groups = new Map<string, ReturnType<typeof samples>>();
  const keys = new Map<string, number>();
  const sellers = new Map<string, number>();
  function ordinal(index: Map<string, number>, id: string) {
    if (!index.has(id)) index.set(id, index.size + 1);
    return index.get(id);
  }
  function add(label: string, row: Sample) {
    const current = groups.get(label) ?? samples();
    current.record(row);
    groups.set(label, current);
  }
  function record(row: Sample) {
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
          ? 'Network · ' +
            (row.funding === FUNDING.FREE || row.funding === FUNDING.WELCOME
              ? row.funding
              : 'unknown')
          : 'BYOK',
      row,
    );
  }
  function result() {
    const ordered = [...groups].sort(
      (left, right) => right[1].totals.total - left[1].totals.total,
    );
    return {
      truncated: ordered.length > OBSERVATION.groups,
      groups: ordered
        .slice(0, OBSERVATION.groups)
        .map(([label, group]) => ({ label, metrics: group.summarize() })),
    };
  }
  return { record, result };
}
export async function performanceFor(
  bindings: GatewayEnv,
  owner: string,
  from: number,
  until: number,
) {
  const all = samples();
  const grouped = segments();
  const timings: { started: number; first: number | null }[] = [];
  const page = bindings.DB.prepare(
    `SELECT r.id,r.started,r.provider,r.funding,r.model,r.key_id AS keyId,k.name,m.seller,m.transport,
 CASE WHEN m.review<=? AND m.resolved IS NULL THEN 1 ELSE 0 END AS review,
 r.status,t.streamed,t.finalized,t.duration,t.first_output AS first,t.first_text AS text,
 t.first_reasoning AS reasoning,t.first_tool AS tool,t.milli_tps/1000.0 AS tps,${cachedInput} AS cached,t.reasoning_tokens AS reasoningTokens
 FROM requests r LEFT JOIN inference_timings t ON t.id=r.id AND t.version=?
 LEFT JOIN apikey k ON k.reference_id=r.owner AND k.id=r.key_id
 LEFT JOIN managed_calls m ON m.id=r.id AND m.owner=r.owner AND m.key_id=r.key_id
 WHERE r.owner=? AND (r.started,r.id)>(?,?) AND r.started<=? AND (r.provider<>? OR m.id IS NOT NULL)
 AND r.rowid<=? ORDER BY r.started,r.id LIMIT ?`,
  );
  const [ceiling, access] = await bindings.DB.batch([
    bindings.DB.prepare(
      'SELECT coalesce(max(rowid),0) AS ceiling FROM requests',
    ),
    bindings.DB.prepare(
      'SELECT kind,code,SUM(total) AS total FROM inference_access WHERE owner=? AND day>=? AND day<=? GROUP BY kind,code',
    ).bind(owner, from, until),
  ]);
  const bound = z.int().parse(ceiling?.results?.[0]?.ceiling);
  let started = from;
  let id = '';
  for (;;) {
    const observations = await page
      .bind(
        until,
        OBSERVATION.version,
        owner,
        started,
        id,
        until,
        PROVIDERS.MANAGED,
        bound,
        OBSERVATION.page,
      )
      .all();
    const rows = z.array(sample).parse(observations.results);
    for (const row of rows) {
      all.record(row);
      grouped.record(row);
      if (successful(row) && row.streamed === 1)
        timings.push({ started: row.started, first: row.first });
    }
    const last = rows.at(-1);
    if (!last || rows.length < OBSERVATION.page) break;
    started = last.started;
    id = last.id;
  }
  return performanceReport.parse({
    version: OBSERVATION.version,
    overall: all.summarize(),
    ...grouped.result(),
    access: access?.results,
    firstOutput: distribution(timings),
  });
}
