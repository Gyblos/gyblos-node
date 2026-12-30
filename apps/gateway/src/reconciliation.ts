import { z } from 'zod/mini';

import { controlAtomic } from '@gyblos/protocol/control-validation';
import { bytesHex } from '@gyblos/protocol/public-validation';

import { ANALYSIS, LIMITS } from './constants';

export { ANALYSIS, LIMITS, REPORT_MINIMUM } from './constants';
const value = z.int().check(z.nonnegative());
const digest = z.string().check(z.regex(/^[a-f0-9]{64}$/u));
const atomic = z.transform(controlAtomic);
const capture = z.strictObject({
  id: z.uuidv4(),
  batch: z.nullable(z.string().check(z.regex(/^[a-f0-9]{32}$/u))),
  inputRate: atomic,
  outputRate: atomic,
  seller: digest,
  model: z.string().check(z.minLength(1), z.maxLength(LIMITS.modelLen)),
  input: value,
  output: value,
  cost: value,
  approved: atomic,
  cumulative: atomic,
  deposit: atomic,
  resolved: value,
});
export type Capture = z.infer<typeof capture>;
export function readCaptures(value: unknown) {
  const rows = z.parse(
    z.array(capture).check(z.minLength(1), z.maxLength(ANALYSIS.maxAuditRows)),
    value,
  );
  if (new Set(rows.map((row) => row.id)).size !== rows.length)
    throw Error('Duplicate entry');
  return rows.sort((left, right) => (left.id < right.id ? -1 : 1));
}

export async function captureTotals(rows: Capture[], through: number) {
  const entries = readCaptures(rows);
  let approvedAtomic = 0;
  let capturedMicros = 0;
  const items = entries.map((row) => {
    if (row.resolved < through - LIMITS.day || row.resolved >= through)
      throw Error('Outside report period');
    approvedAtomic += Number(row.approved);
    capturedMicros += row.cost;
    return [
      row.id,
      row.batch,
      row.seller,
      row.model,
      row.inputRate,
      row.outputRate,
      row.input,
      row.output,
      row.cost,
      row.approved,
      row.cumulative,
      row.deposit,
      row.resolved,
    ];
  });
  if (
    !Number.isSafeInteger(approvedAtomic) ||
    !Number.isSafeInteger(capturedMicros)
  )
    throw Error('Amount exceeds limit');
  const data = new TextEncoder().encode(JSON.stringify([through, items]));
  const fingerprint = bytesHex(
    new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
  );
  return {
    through,
    fingerprint,
    requests: rows.length,
    approvedAtomic,
    capturedMicros,
  };
}
