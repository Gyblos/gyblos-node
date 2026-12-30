import { z } from 'zod/mini';

import type { D1Database } from '@gyblos/worker/d1';

import {
  ANALYSIS,
  CREDIT_EVENT,
  LIMITS,
  MANAGED_TRANSPORT,
  PROVIDERS,
  REPORT_MINIMUM,
} from '../constants';
import { parseJson } from '../contract';
import { captureTotals, readCaptures } from '../reconciliation';
import { discrepancy } from './economy';
import { rows, type Settings } from './friction';

const count = z.int().check(z.nonnegative());
const audit = z
  .strictObject({
    through: count,
    asOf: count,
    requests: z
      .int()
      .check(z.gte(REPORT_MINIMUM), z.lte(ANALYSIS.maxAuditRows)),
    approvedAtomic: count,
    capturedMicros: count,
    settledAtomic: count,
    fingerprint: z.string().check(z.regex(/^[a-f0-9]{64}$/u)),
    mismatch: z.boolean(),
    distributed: z.boolean(),
  })
  .check(
    z.refine(
      (row) =>
        row.settledAtomic <= row.approvedAtomic &&
        (!row.distributed ||
          (!row.mismatch && row.settledAtomic === row.approvedAtomic)),
    ),
  );
const query = `SELECT * FROM (WITH scoped AS (SELECT ref,owner,amount,created FROM credit_ledger c WHERE kind='${CREDIT_EVENT.CAPTURE}' AND created>=? AND created<?
 AND NOT (c.amount=0 AND EXISTS (SELECT 1 FROM managed_calls z WHERE z.id=c.ref AND z.owner=c.owner AND z.cost=0 AND z.approved='0')))
 SELECT l.ref id,m.batch_id batch,m.seller,m.model,m.input_rate inputRate,m.output_rate outputRate,m.cached_input_rate cachedInputRate,m.cached_input cachedInputTokens,m.input,m.output,l.amount cost,m.approved,m.cumulative,m.deposit,l.created resolved,
 CASE WHEN r.provider='${PROVIDERS.MANAGED}' AND r.model=m.alias AND r.started=m.created AND r.input=m.input AND r.output=m.output AND r.cached_input IS m.cached_input
 AND m.cost=l.amount AND m.resolved=l.created AND m.cost<=m.ceiling AND m.input<=m.max_input AND m.output<=m.max_output
 AND ((m.transport='${MANAGED_TRANSPORT.HTTPS}' AND m.batch_id IS NOT NULL) OR (m.transport='${MANAGED_TRANSPORT.NATIVE}' AND m.batch_id IS NULL)) THEN 1 ELSE 0 END matched
 FROM scoped l LEFT JOIN managed_calls m ON m.owner=l.owner AND m.id=l.ref
 LEFT JOIN requests r ON r.id=m.id AND r.owner=m.owner AND r.key_id=m.key_id
 WHERE (SELECT COUNT(DISTINCT owner) FROM scoped)>=? LIMIT ?)`;
async function read(settings: Settings, through: number, now: number) {
  if (!settings.SETTLEMENT_AUDITS) return null;
  const pending = settings.SETTLEMENT_AUDITS.get('settlement/' + through);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ANALYSIS.evidenceTimeout);
  });
  const raw = await Promise.race([timeout, pending]).finally(() =>
    clearTimeout(timer),
  );
  if (!raw || raw.length > LIMITS.console) return null;
  const parsed = audit.safeParse(parseJson(raw));
  if (!parsed.success) return null;
  const row = parsed.data;
  return row.through === through &&
    row.asOf >= through &&
    row.asOf >= now - ANALYSIS.maxAge &&
    row.asOf <= now
    ? row
    : null;
}
export async function settlementReport(
  db: D1Database,
  settings: Settings,
  through: number,
  now: number,
) {
  const start = through - LIMITS.day;
  const [captures, daily] = await db.batch([
    db
      .prepare(query)
      .bind(start, through, REPORT_MINIMUM, ANALYSIS.maxAuditRows + 1),
    db.prepare(discrepancy).bind('[]', start, through, start, through),
  ]);
  const results = rows(captures);
  if (!results.length || results.length > ANALYSIS.maxAuditRows) return null;
  const { fingerprint, ...totals } = await captureTotals(
    readCaptures(results.map(({ matched: _matched, ...row }) => row)),
    through,
  );
  const unverified = {
    ...totals,
    asOf: null,
    settledAtomic: null,
    distributed: false,
  };
  if (rows(daily)[0]?.broken !== 0 || results.some((row) => row.matched !== 1))
    return { ...unverified, mismatch: true };
  const evidence = await read(settings, through, now).catch(() => null);
  if (!evidence) return { ...unverified, mismatch: false };
  if (
    evidence.fingerprint !== fingerprint ||
    evidence.requests !== totals.requests ||
    evidence.approvedAtomic !== totals.approvedAtomic ||
    evidence.capturedMicros !== totals.capturedMicros
  )
    return { ...unverified, mismatch: true };
  const { asOf, settledAtomic, mismatch, distributed } = evidence;
  return { ...totals, asOf, settledAtomic, mismatch, distributed };
}
