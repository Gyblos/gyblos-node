import { readFileSync } from 'node:fs';

import {
  GROWTH_ERRORS,
  GROWTH_REFERENCE_BASES,
  GROWTH_REPORT,
} from './constants';
import { GrowthReportError } from './errors';

export type GrowthReferenceBasis =
  (typeof GROWTH_REFERENCE_BASES)[keyof typeof GROWTH_REFERENCE_BASES];

export interface MatchedReference {
  modelId: string;
  status: 'matched';
  openRouterId: string;
  inputUsdPerMtok: string;
  outputUsdPerMtok: string;
  date: string;
  sourceUrl: string;
  basis: GrowthReferenceBasis;
}

export interface UnmatchedReference {
  modelId: string;
  status: 'no_exact_listing';
  date: string;
  sourceUrl: string;
  reason: string;
}

export type ReferencePrice = MatchedReference | UnmatchedReference;

const USD_PATTERN = /^\d+(\.\d{1,6})?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE_LENGTH = 10;
export const ATOMIC_PER_USD = 1_000_000n;
export const USD_DECIMALS = 6;
const MATCHED_KEYS = [
  'modelId',
  'status',
  'openRouterId',
  'inputUsdPerMtok',
  'outputUsdPerMtok',
  'date',
  'sourceUrl',
  'basis',
];
const UNMATCHED_KEYS = ['modelId', 'status', 'date', 'sourceUrl', 'reason'];

const refused = () => new GrowthReportError(GROWTH_ERRORS.referencesShape);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string' || value.length === 0) throw refused();
  return value;
}

function isCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return (
    Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, ISO_DATE_LENGTH) === value
  );
}

function checkedDate(row: Record<string, unknown>): string {
  const date = textOf(row, 'date');
  if (!isCalendarDate(date)) throw refused();
  return date;
}

function checkedSourceUrl(row: Record<string, unknown>): string {
  const sourceUrl = textOf(row, 'sourceUrl');
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    throw refused();
  }
  if (url.protocol !== 'https:') throw refused();
  return sourceUrl;
}

function checkedUsd(row: Record<string, unknown>, key: string): string {
  const value = textOf(row, key);
  if (!USD_PATTERN.test(value)) throw refused();
  return value;
}

function onlyKeys(row: Record<string, unknown>, keys: readonly string[]) {
  if (!Object.keys(row).every((key) => keys.includes(key))) throw refused();
}

function isBasis(value: unknown): value is GrowthReferenceBasis {
  return Object.values(GROWTH_REFERENCE_BASES).some((basis) => basis === value);
}

function basisOf(row: Record<string, unknown>): GrowthReferenceBasis {
  const basis: unknown = row.basis;
  if (!isBasis(basis)) throw refused();
  return basis;
}

function parseEntry(value: unknown): ReferencePrice {
  if (!isRecord(value)) throw refused();
  const modelId = textOf(value, 'modelId');
  if (!GROWTH_REPORT.modelIdPattern.test(modelId)) throw refused();
  const status = textOf(value, 'status');
  if (status === 'matched') {
    onlyKeys(value, MATCHED_KEYS);
    const outputUsdPerMtok = checkedUsd(value, 'outputUsdPerMtok');
    if (outputAtomicOf(outputUsdPerMtok) === 0n) throw refused();
    return {
      modelId,
      status,
      openRouterId: textOf(value, 'openRouterId'),
      inputUsdPerMtok: checkedUsd(value, 'inputUsdPerMtok'),
      outputUsdPerMtok,
      date: checkedDate(value),
      sourceUrl: checkedSourceUrl(value),
      basis: basisOf(value),
    };
  }
  if (status === 'no_exact_listing') {
    onlyKeys(value, UNMATCHED_KEYS);
    return {
      modelId,
      status,
      date: checkedDate(value),
      sourceUrl: checkedSourceUrl(value),
      reason: textOf(value, 'reason'),
    };
  }
  throw refused();
}

export function parseReferencePrices(value: unknown): ReferencePrice[] {
  if (!isRecord(value)) throw refused();
  onlyKeys(value, ['entries']);
  const entries: unknown = value.entries;
  if (!Array.isArray(entries)) throw refused();
  const parsed = entries.map(parseEntry);
  const ids = new Set(parsed.map((entry) => entry.modelId));
  if (ids.size !== parsed.length) throw refused();
  return parsed;
}

export function outputAtomicOf(usdPerMtok: string): bigint {
  if (!USD_PATTERN.test(usdPerMtok)) throw refused();
  const [whole = '0', fraction = ''] = usdPerMtok.split('.');
  return (
    BigInt(whole) * ATOMIC_PER_USD + BigInt(fraction.padEnd(USD_DECIMALS, '0'))
  );
}

export function readReferencePrices(path: string): ReferencePrice[] {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new GrowthReportError(GROWTH_ERRORS.referencesRead);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw refused();
  }
  return parseReferencePrices(value);
}
