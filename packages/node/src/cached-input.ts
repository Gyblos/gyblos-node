import { loadJson, saveJson } from '@gyblos/runtime';
import {
  createDiagnostics,
  diagnosticCause,
  type DiagnosticSink,
} from '@gyblos/runtime/diagnostics';

import { CACHED_INPUT, CACHED_INPUT_DIAGNOSTICS } from './constants';

export interface AnswerInput {
  inputTokens: number;
  cachedTokens?: number;
}

export interface CachedInputTotals {
  modelId: string;
  answers: number;
  reported: number;
  inputTokens: number;
  cachedTokens: number;
}

interface CachedInputDay extends CachedInputTotals {
  day: number;
}

export interface CachedInputRecorder {
  record(modelId: string, answer: AnswerInput): void;
}

const MODEL_ID = /^[A-Za-z0-9._:/@-]{1,128}$/;
const dayOf = (now: number) => Math.floor(now / CACHED_INPUT.dayMs);
const whole = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

function parsedDay(value: unknown): CachedInputDay | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { day, modelId, answers, reported, inputTokens, cachedTokens } =
    value as Record<string, unknown>;
  return typeof modelId === 'string' &&
    MODEL_ID.test(modelId) &&
    whole(day) &&
    whole(answers) &&
    whole(reported) &&
    whole(inputTokens) &&
    whole(cachedTokens) &&
    reported <= answers &&
    cachedTokens <= inputTokens &&
    (reported === 0 || inputTokens > 0)
    ? { day, modelId, answers, reported, inputTokens, cachedTokens }
    : undefined;
}

function parsedDays(value: unknown): CachedInputDay[] | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { version, days } = value as Record<string, unknown>;
  if (version !== CACHED_INPUT.version || !Array.isArray(days))
    return undefined;
  const rows = days.map(parsedDay).filter((row) => row !== undefined);
  return rows.length === days.length ? rows : undefined;
}

export function parseCachedInput(text: string): CachedInputDay[] | undefined {
  try {
    return parsedDays(JSON.parse(text));
  } catch {
    return undefined;
  }
}

const recent = (days: readonly CachedInputDay[], now: number) =>
  days.filter(
    ({ day }) => day > dayOf(now) - CACHED_INPUT.days && day <= dayOf(now),
  );

const emptyTotals = (modelId: string): CachedInputTotals => ({
  modelId,
  answers: 0,
  reported: 0,
  inputTokens: 0,
  cachedTokens: 0,
});

export function recentCachedInput(
  days: readonly CachedInputDay[],
  now: number,
): CachedInputTotals[] {
  const models = new Map<string, CachedInputTotals>();
  for (const row of recent(days, now)) {
    const total = models.get(row.modelId) ?? emptyTotals(row.modelId);
    total.answers += row.answers;
    total.reported += row.reported;
    total.inputTokens += row.inputTokens;
    total.cachedTokens += row.cachedTokens;
    models.set(row.modelId, total);
  }
  return [...models.values()].sort((left, right) =>
    left.modelId.localeCompare(right.modelId),
  );
}

function writeReporter(sink: DiagnosticSink | undefined) {
  const diagnostics = createDiagnostics({
    component: CACHED_INPUT_DIAGNOSTICS.component,
    operation: CACHED_INPUT_DIAGNOSTICS.operation,
    phases: [CACHED_INPUT_DIAGNOSTICS.phase],
    codes: [CACHED_INPUT_DIAGNOSTICS.code],
    sink,
  });
  let reported = false;
  return (error: unknown) => {
    if (reported) return;
    reported = true;
    diagnostics.start().report({
      phase: CACHED_INPUT_DIAGNOSTICS.phase,
      code: CACHED_INPUT_DIAGNOSTICS.code,
      cause: diagnosticCause(error),
    });
  };
}

export async function openCachedInput(options: {
  path: string;
  now?: () => number;
  diagnostics?: DiagnosticSink;
}) {
  const now = options.now ?? Date.now;
  const failed = writeReporter(options.diagnostics);
  let days =
    parsedDays(await loadJson(options.path).catch(() => undefined)) ?? [];
  let changed = false;
  let writing: Promise<void> | undefined;
  const write = async () => {
    while (changed) {
      changed = false;
      await saveJson(options.path, {
        version: CACHED_INPUT.version,
        days,
      }).catch(failed);
    }
    writing = undefined;
  };
  const settled = async () => {
    await writing;
  };
  return {
    record(modelId: string, { inputTokens, cachedTokens }: AnswerInput) {
      if (inputTokens <= 0) return;
      const at = now();
      days = recent(days, at);
      const day = dayOf(at);
      let row = days.find(
        (entry) => entry.day === day && entry.modelId === modelId,
      );
      if (!row) {
        row = { day, ...emptyTotals(modelId) };
        days.push(row);
      }
      row.answers++;
      if (cachedTokens !== undefined) {
        row.reported++;
        row.inputTokens += inputTokens;
        row.cachedTokens += cachedTokens;
      }
      changed = true;
      writing ??= write();
    },
    settled,
    close: settled,
  };
}
