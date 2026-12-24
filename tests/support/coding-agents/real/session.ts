import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { tryAcquireProcessLock } from '@gyblos/runtime/private-file';

import { CODING_AGENTS } from '../tools';
import { REAL_MODELS, REAL_RUN, REAL_STOPS } from './constants';
import { checkProviderKey, readProviderKey, RealRunRefusal } from './key';
import { moneyLedger } from './ledger';
import {
  realRun,
  realRunName,
  savedResult,
  type RealResult,
  type RealRunOptions,
} from './run';

export const REAL_MODES = { CHECK: 'check', FULL: 'full' } as const;
export type RealMode = (typeof REAL_MODES)[keyof typeof REAL_MODES];

export interface RealSessionOptions {
  readonly mode: RealMode;
  readonly keyFile: string;
  readonly results: string;
  readonly request: typeof fetch;
  readonly signal: AbortSignal;
  readonly say: (line: string) => void;
}

const money = (usd: number) => `${usd.toFixed(3)} USD`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const line = (result: RealResult) =>
  [
    result.passed ? 'PASS' : 'FAIL',
    `${result.model} round ${result.round} ${result.tool}:`,
    `${result.steps} steps in ${result.seconds} s, ${money(result.usd)},`,
    `Gyblos added ${seconds(result.firstAnswerMs)} to the first answer and up to ${seconds(result.longestAddedMs)} to a later one,`,
    result.correct ? 'the work is correct.' : 'the work is not correct.',
    ...result.blocking,
    ...result.notes,
  ].join(' ');

function plan(mode: RealMode) {
  if (mode === REAL_MODES.CHECK)
    return [{ model: REAL_MODELS[0], round: 0, agent: CODING_AGENTS.codex }];
  return REAL_MODELS.flatMap((model) =>
    Array.from({ length: REAL_RUN.rounds }, (_, index) =>
      Object.values(CODING_AGENTS).map((agent) => ({
        model,
        round: index + 1,
        agent,
      })),
    ).flat(),
  );
}

async function lockedSession(
  options: RealSessionOptions,
  run: (options: RealRunOptions) => Promise<RealResult> = realRun,
): Promise<boolean> {
  const { mode, results, request, signal, say } = options;
  const key = await readProviderKey(options.keyFile);
  const left = await checkProviderKey(key, request);
  const ledger = moneyLedger(
    join(results, 'money.json'),
    REAL_RUN.totalUsd,
    mode === REAL_MODES.CHECK ? REAL_RUN.checkUsd : undefined,
  );
  say(
    `The key works and has ${money(left)} left. Spent by this test so far: ${money(ledger.total())} of ${money(REAL_RUN.totalUsd)}.`,
  );
  const rows: RealResult[] = [];
  const runs = plan(mode);
  for (const { model, round, agent } of runs) {
    const name = realRunName(model.id, round, agent.tool);
    const saved =
      mode === REAL_MODES.FULL ? await savedResult(results, name) : undefined;
    if (saved) {
      rows.push(saved);
      say(`${line(saved)} (from before)`);
      continue;
    }
    if (signal.aborted) break;
    say(`Running ${agent.tool} with ${model.id}, round ${round}...`);
    const result = await run({
      agent,
      model,
      round,
      key,
      ledger,
      request,
      results,
      signal,
    }).catch(async (error: unknown) => {
      if (signal.aborted) return undefined;
      const file = join(results, 'error.txt');
      const text = error instanceof Error ? (error.stack ?? '') : 'unknown';
      await writeFile(file, text.replaceAll(key, '<key>'), { mode: 0o600 });
      throw new RealRunRefusal(
        `The test stopped by an error of its own. Details: ${file}`,
      );
    });
    if (!result || signal.aborted) break;
    rows.push(result);
    say(line(result));
    if (result.stopped === REAL_STOPS.MONEY) {
      say('Stopped: the money limit of this test is reached.');
      break;
    }
    if (result.stopped === REAL_STOPS.PROVIDER) {
      say('Stopped: OpenRouter refused the request. Check the key.');
      break;
    }
  }
  const passed = rows.filter((row) => row.passed).length;
  const summary = `${passed} of ${runs.length} runs passed, ${rows.filter((row) => row.correct).length} with correct work. Spent now: ${money(ledger.now())}. Spent in total: ${money(ledger.total())}.`;
  say(summary);
  await writeFile(
    join(results, `summary-${mode}.txt`),
    `${[...rows.map(line), summary].join('\n')}\n`,
    { mode: 0o600 },
  );
  say(`Results: ${results}`);
  return passed === runs.length;
}

export async function realSession(
  options: RealSessionOptions,
  run?: (options: RealRunOptions) => Promise<RealResult>,
): Promise<boolean> {
  await mkdir(options.results, { recursive: true, mode: 0o700 });
  const lock = await tryAcquireProcessLock(join(options.results, 'lock'));
  if (!lock)
    throw new RealRunRefusal('This test is already running. Wait for it.');
  try {
    return await lockedSession(options, run);
  } finally {
    await lock.release();
  }
}
