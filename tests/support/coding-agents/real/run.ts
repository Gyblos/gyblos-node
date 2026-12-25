import { AssertionError } from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { keepRigCurrent } from '../../concurrency-load/rig-clock';
import { agentBench } from '../bench';
import type { CodingAgent } from '../tools';
import {
  REAL_RUN,
  REAL_STOPS,
  type RealModel,
  type RealStop,
} from './constants';
import type { MoneyLedger } from './ledger';
import { realProvider } from './provider';
import { realSandbox } from './sandbox';
import { checkRealTask, realPrompt, writeRealTask } from './task';
import { realBlocking } from './verdict';

const TASK = '1';

export interface RealResult {
  readonly model: string;
  readonly tool: string;
  readonly round: number;
  readonly passed: boolean;
  readonly blocking: readonly string[];
  readonly notes: readonly string[];
  readonly stopped: RealStop | null;
  readonly seconds: number;
  readonly steps: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cutAnswers: number;
  readonly firstAnswerMs: number;
  readonly longestAddedMs: number;
  readonly longestPauseMs: number;
  readonly refused: Readonly<Record<string, number>>;
  readonly retries: number;
  readonly compactions: number;
  readonly correct: boolean;
  readonly usd: number;
}
export interface RealRunOptions {
  readonly agent: CodingAgent;
  readonly model: RealModel;
  readonly round: number;
  readonly key: string;
  readonly ledger: MoneyLedger;
  readonly request: typeof fetch;
  readonly results: string;
  readonly signal: AbortSignal;
}

export const realRunName = (model: string, round: number, tool: string) =>
  `${model}-${round}-${tool}`;

export async function realRun(options: RealRunOptions): Promise<RealResult> {
  const { agent, model, round, ledger, signal } = options;
  const before = ledger.total();
  const provider = await realProvider(options);
  const bench = await agentBench(agent, {
    engine: () => Promise.resolve(provider),
    engineToken: provider.token,
    model,
    hostMs: REAL_RUN.hostMs,
    prompt: realPrompt,
    prepareTask: writeRealTask,
    profile: realSandbox,
  }).catch(async (error: unknown) => {
    await provider.close();
    throw error;
  });
  const rig = keepRigCurrent(bench.host);
  try {
    const began = performance.now();
    const run = await bench.run(
      TASK,
      REAL_RUN.agentMs,
      AbortSignal.any([signal, provider.stopping]),
    );
    const totalMs = performance.now() - began;
    const measured = bench.measured(`${model.id} round ${round}`, totalMs);
    const checked = await checkRealTask(run.cwd, bench.folder);
    const charge = await bench.money().then(
      () => undefined,
      (error: unknown) =>
        error instanceof AssertionError
          ? error.message.slice(0, 600)
          : 'The charge could not be read',
    );
    const stopped = provider.stopped() ?? null;
    const failed = provider.calls.filter((call) => call.failed);
    const blocking = [
      ...(charge === undefined ? [] : [`The charge is not exact: ${charge}`]),
      ...realBlocking({
        gateway: bench.gateway,
        calls: provider.calls,
        measured,
        stopped,
      }),
    ];
    const unmeasured = provider.calls.filter(
      ({ paid }) => paid.most[0] > 0 && paid.least[0] === 0,
    );
    const ended = run.code === 0 && !run.timedOut;
    const notes = [
      ...(stopped === REAL_STOPS.CALLS
        ? [`Stopped at ${REAL_RUN.calls} steps`]
        : []),
      ...(ended || stopped !== null
        ? []
        : [
            run.timedOut
              ? 'The tool did not finish in time'
              : `The tool ended with code ${run.code}`,
          ]),
      ...(failed.length
        ? [
            `The model's provider failed ${failed.length} times; refused: ${JSON.stringify(measured.refused)}`,
          ]
        : []),
      ...(unmeasured.length
        ? [
            `${unmeasured.length} cut answers came without a count, so their charge is only checked against its maximum`,
          ]
        : []),
      ...(checked.testsUnchanged ? [] : ['The visible tests were changed']),
      ...(checked.correct ? [] : ['The hidden tests fail']),
      ...(measured.outside.length
        ? [
            `Blocked outside requests: ${[...new Set(measured.outside)].join(', ')}`,
          ]
        : []),
    ];
    const sum = (field: 'input' | 'output') =>
      provider.calls.reduce((total, call) => total + call[field], 0);
    const result: RealResult = {
      model: model.id,
      tool: agent.tool,
      round,
      passed: ended && stopped === null && blocking.length === 0,
      blocking,
      notes,
      stopped,
      seconds: Math.round(totalMs / 1000),
      steps: provider.calls.length,
      inputTokens: sum('input'),
      outputTokens: sum('output'),
      cutAnswers: provider.calls.filter((call) => call.cut).length,
      firstAnswerMs: measured.firstAnswerMs,
      longestAddedMs: measured.addedPerStepMs.max,
      longestPauseMs: measured.pauseMs.max,
      refused: measured.refused,
      retries: measured.retries,
      compactions: measured.compactions,
      correct: checked.correct && checked.testsUnchanged,
      usd: ledger.total() - before,
    };
    const folder = join(
      options.results,
      realRunName(model.id, round, agent.tool),
    );
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const clean = (text: string) => text.replaceAll(options.key, '<key>');
    const save = (name: string, text: string) =>
      writeFile(join(folder, name), clean(text), { mode: 0o600 });
    await save('output.txt', run.output);
    await save('last-request.json', bench.gateway.requests.at(-1)?.body ?? '');
    await save('hidden-tests.txt', checked.tests);
    await save('calls.json', JSON.stringify(provider.calls, null, 1));
    await mkdir(join(folder, 'src'), { recursive: true });
    for (const { name, text } of checked.source) {
      await mkdir(dirname(join(folder, 'src', name)), { recursive: true });
      await save(join('src', name), text);
    }
    if (!signal.aborted)
      await save('result.json', `${JSON.stringify(result, null, 1)}\n`);
    return result;
  } finally {
    await rig.stop();
    await bench.close();
  }
}

export async function savedResult(
  results: string,
  name: string,
): Promise<RealResult | undefined> {
  try {
    const saved: RealResult = JSON.parse(
      await readFile(join(results, name, 'result.json'), 'utf8'),
    );
    return saved.stopped === null || saved.stopped === REAL_STOPS.CALLS
      ? saved
      : undefined;
  } catch {
    return undefined;
  }
}
