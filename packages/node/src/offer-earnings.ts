import {
  controlArray,
  controlFail,
  controlIdentifier,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { EARNINGS, EARNINGS_DIAGNOSTICS } from './constants';

export interface EarningsSample {
  costPicoUsd: string;
  revenuePicoUsd: string;
  savingsPicoUsd: string;
}
export interface EarningsRecorder {
  record(modelId: string, sample: EarningsSample | undefined): void;
}
interface ModelDay {
  day: number;
  modelId: string;
  reported: number;
  missing: number;
  totals: EarningsSample;
  latest: EarningsSample | null;
}
const dayOf = (now: number) => Math.floor(controlInteger(now) / EARNINGS.dayMs);
const maxCount = Math.floor(Number.MAX_SAFE_INTEGER / EARNINGS.days);
const zero: EarningsSample = {
  costPicoUsd: '0',
  revenuePicoUsd: '0',
  savingsPicoUsd: '0',
};
const plus = (left: string, right: string) =>
  String(BigInt(left) + BigInt(right));

function add(left: EarningsSample, right: EarningsSample): EarningsSample {
  return {
    costPicoUsd: plus(left.costPicoUsd, right.costPicoUsd),
    revenuePicoUsd: plus(left.revenuePicoUsd, right.revenuePicoUsd),
    savingsPicoUsd: plus(left.savingsPicoUsd, right.savingsPicoUsd),
  };
}

function amount(value: unknown, signed = false) {
  if (
    typeof value !== 'string' ||
    value.length > EARNINGS.maxDigits ||
    !/^(0|-?[1-9][0-9]*)$/.test(value) ||
    (!signed && value.startsWith('-'))
  )
    return controlFail();
  return value;
}

function sample(value: unknown): EarningsSample {
  const fields = controlObject(value, Object.keys(zero));
  return {
    costPicoUsd: amount(fields.costPicoUsd),
    revenuePicoUsd: amount(fields.revenuePicoUsd),
    savingsPicoUsd: amount(fields.savingsPicoUsd, true),
  };
}

function parsedRow(value: unknown): ModelDay {
  const row = controlObject(value, [
    'day',
    'modelId',
    'reported',
    'missing',
    'totals',
    'latest',
  ]);
  const reported = controlInteger(row.reported, 0, maxCount);
  const missing = controlInteger(row.missing, 0, maxCount - reported);
  const totals = sample(row.totals);
  const latest = row.latest === null ? null : sample(row.latest);
  if ((!missing && !latest) || (!reported && latest)) return controlFail();
  if (!reported && Object.values(totals).some((value) => value !== '0'))
    return controlFail();
  if (
    latest &&
    (BigInt(totals.costPicoUsd) < BigInt(latest.costPicoUsd) ||
      BigInt(totals.revenuePicoUsd) < BigInt(latest.revenuePicoUsd))
  )
    return controlFail();
  if (
    latest &&
    reported === 1 &&
    (latest.costPicoUsd !== totals.costPicoUsd ||
      latest.revenuePicoUsd !== totals.revenuePicoUsd ||
      latest.savingsPicoUsd !== totals.savingsPicoUsd)
  )
    return controlFail();
  return {
    day: controlInteger(row.day),
    modelId: controlIdentifier(row.modelId),
    reported,
    missing,
    totals,
    latest,
  };
}

async function load(path: string) {
  const text = await readPrivateFile(path, EARNINGS.maxBytes);
  if (text === undefined) return [];
  const state = controlObject(JSON.parse(text), ['version', 'days']);
  if (state.version !== EARNINGS.version) return controlFail();
  const days = controlArray(state.days, EARNINGS.maxRows).map(parsedRow);
  const keys = new Set(days.map((row) => row.day + ' ' + row.modelId));
  if (keys.size !== days.length) return controlFail();
  return days;
}

function metrics(value: EarningsSample | null) {
  if (!value) return null;
  const revenue = BigInt(value.revenuePicoUsd);
  const profit = revenue - BigInt(value.costPicoUsd);
  return {
    ...value,
    profitPicoUsd: String(profit),
    marginBps: revenue
      ? String((profit * EARNINGS.basisPoints) / revenue)
      : null,
    loss: profit < 0n,
  };
}
export type EarningsMetrics = NonNullable<ReturnType<typeof metrics>>;

function recent(days: ModelDay[], today: number) {
  const models = new Map<string, ModelDay>();
  for (const row of days.sort((left, right) => left.day - right.day)) {
    if (row.day <= today - EARNINGS.days || row.day > today) continue;
    const prev = models.get(row.modelId);
    models.set(
      row.modelId,
      prev
        ? {
            ...row,
            reported: prev.reported + row.reported,
            missing: prev.missing + row.missing,
            totals: add(prev.totals, row.totals),
          }
        : row,
    );
  }
  return [...models.values()]
    .sort((left, right) => left.modelId.localeCompare(right.modelId))
    .map(({ modelId, reported, missing, totals, latest }) => ({
      modelId,
      days: EARNINGS.days,
      reported,
      missing,
      totals: metrics(reported ? totals : null),
      latest: metrics(latest),
    }));
}

export async function readEarnings(path: string, now: number) {
  try {
    return recent(await load(path), dayOf(now));
  } catch {
    return undefined;
  }
}

function append(
  days: ModelDay[],
  day: number,
  modelId: string,
  latest: EarningsSample | null,
) {
  const rows = days.filter((row) => row.day > day - EARNINGS.days);
  const index = rows.findIndex(
    (row) => row.day === day && row.modelId === modelId,
  );
  const prev = rows[index];
  const totals = prev?.totals ?? zero;
  const row = parsedRow({
    day,
    modelId,
    reported: (prev?.reported ?? 0) + (latest ? 1 : 0),
    missing: (prev?.missing ?? 0) + (latest ? 0 : 1),
    totals: latest ? add(totals, latest) : totals,
    latest,
  });
  if (prev) rows.splice(index, 1);
  rows.push(row);
  return rows.slice(-EARNINGS.maxRows);
}

function reporter(sink?: DiagnosticSink) {
  const { component, operation, phases, codes } = EARNINGS_DIAGNOSTICS;
  const diagnostics = createDiagnostics({
    component,
    operation,
    phases: Object.values(phases),
    codes: Object.values(codes),
    sink,
  });
  const failed = new Set<keyof typeof phases>();
  return (phase: keyof typeof phases, error: unknown) => {
    if (failed.has(phase)) return;
    failed.add(phase);
    diagnostics.start().report({
      phase: phases[phase],
      code: codes[phase],
      cause: diagnosticCause(error),
    });
  };
}

export async function openEarnings(options: {
  path: string;
  now?: () => number;
  diagnostics?: DiagnosticSink;
}): Promise<EarningsRecorder & { close(): Promise<void> }> {
  const { path, now = Date.now } = options;
  const failed = reporter(options.diagnostics);
  let days = await load(path).catch((error: unknown) => {
    failed(EARNINGS_DIAGNOSTICS.phases.read, error);
    return [];
  });
  let dirty = false;
  let writing: Promise<void> | undefined;
  const write = async () => {
    while (dirty) {
      dirty = false;
      try {
        const text = JSON.stringify({ version: EARNINGS.version, days }) + '\n';
        await writePrivateFile(path, text, EARNINGS.maxBytes);
      } catch (error) {
        failed(EARNINGS_DIAGNOSTICS.phases.write, error);
      }
    }
    writing = undefined;
  };
  return {
    record(modelId, value) {
      try {
        days = append(
          days,
          dayOf(now()),
          modelId,
          value === undefined ? null : sample(value),
        );
        dirty = true;
        writing ??= write();
      } catch (error) {
        failed(EARNINGS_DIAGNOSTICS.phases.sample, error);
      }
    },
    async close() {
      await writing;
    },
  };
}
