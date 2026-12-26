import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { tryAcquireProcessLock } from '@gyblos/runtime/private-file';

import { CODING_AGENTS, type CodingAgent } from '../tools';
import {
  REAL_MODELS,
  REAL_RUN,
  REAL_STOP_REASONS,
  REAL_STOPS,
  type RealModel,
} from './constants';
import { checkProviderKey, readProviderKey, RealRunRefusal } from './key';
import { moneyLedger } from './ledger';
import {
  realRun,
  realRunName,
  savedResult,
  type RealResult,
  type RealRunOptions,
} from './run';
import { REAL_SITUATIONS, type RealSituation } from './situations';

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
const part = ({
  round,
  situation,
}: {
  readonly round: number;
  readonly situation: string | null;
}) => situation ?? `round ${round}`;
const verdict = ({ passed, stopped, untested, blocking }: RealResult) => {
  if (passed) return 'PASS';
  if (blocking.length) return 'FAIL';
  if (stopped !== null) return 'STOPPED';
  return untested === null ? 'FAIL' : 'NOT TESTED';
};
export const realLine = (result: RealResult) =>
  [
    `${verdict(result)} ${result.model} ${part(result)} ${result.tool}: ${result.steps} steps in ${result.seconds} s, ${money(result.usd)}, Gyblos added ${seconds(result.firstAnswerMs)} to the first answer and up to ${seconds(result.longestAddedMs)} to a later one, the work is ${result.correct ? '' : 'not '}correct`,
    ...result.blocking,
    ...(result.stopped === null ? [] : [REAL_STOP_REASONS[result.stopped]]),
    ...(result.untested ? [result.untested] : []),
    ...result.notes,
  ]
    .join('. ')
    .concat('.');

interface Planned {
  readonly model: RealModel;
  readonly round: number;
  readonly agent: CodingAgent;
  readonly situation?: RealSituation;
}
function plan(mode: RealMode): Planned[] {
  if (mode === REAL_MODES.CHECK)
    return [{ model: REAL_MODELS[0], round: 0, agent: CODING_AGENTS.codex }];
  const situations = REAL_MODELS.flatMap((model) =>
    REAL_SITUATIONS.map((situation) => ({
      model,
      round: 0,
      agent: situation.agent,
      situation,
    })),
  );
  const rounds = REAL_MODELS.flatMap((model) =>
    Array.from({ length: REAL_RUN.rounds }, (_, index) =>
      Object.values(CODING_AGENTS).map((agent) => ({
        model,
        round: index + 1,
        agent,
      })),
    ).flat(),
  );
  return [...situations, ...rounds];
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
  for (const { model, round, agent, situation } of runs) {
    const label = part({ round, situation: situation?.name ?? null });
    const name = realRunName(
      model.id,
      situation?.name ?? String(round),
      agent.tool,
    );
    const saved =
      mode === REAL_MODES.FULL ? await savedResult(results, name) : undefined;
    if (saved) {
      rows.push(saved);
      say(`${realLine(saved)} (from before)`);
      continue;
    }
    if (signal.aborted) break;
    say(`Running ${agent.tool} with ${model.id}, ${label}...`);
    const result = await run({
      agent,
      model,
      round,
      ...(situation && { situation }),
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
    say(realLine(result));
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
    `${[...rows.map(realLine), summary].join('\n')}\n`,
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
