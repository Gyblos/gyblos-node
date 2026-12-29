import { AssertionError } from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { createModelTokenizer } from '@gyblos/engine-ollama';
import { BUYER_CHANNEL_STATES } from '@gyblos/node/constants';

import { cliE2eMoney } from '../../cli-e2e-money';
import { cliE2eTokenizer } from '../../cli-e2e-tokenizer';
import { cliE2eUntil } from '../../cli-e2e-wait';
import { keepRigCurrent } from '../../concurrency-load/rig-clock';
import { agentBench } from '../bench';
import { questions } from '../measure';
import type { CodingAgent } from '../tools';
import {
  REAL_RUN,
  REAL_STOPS,
  type RealModel,
  type RealStop,
} from './constants';
import type { MoneyLedger } from './ledger';
import { realProvider, type RealCall } from './provider';
import { realSandbox } from './sandbox';
import type { RealSituation, SituationSeen } from './situations';
import { checkRealTask, realPrompt, writeRealTask } from './task';
import { realBlocking } from './verdict';

const TASK = '1';

export interface RealResult {
  readonly model: string;
  readonly tool: string;
  readonly round: number;
  readonly situation: string | null;
  readonly untested: string | null;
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
  readonly providerFailures: number;
  readonly compactions: number;
  readonly correct: boolean;
  readonly usd: number;
}
export interface RealRunOptions {
  readonly agent: CodingAgent;
  readonly model: RealModel;
  readonly round: number;
  readonly situation?: RealSituation;
  readonly key: string;
  readonly ledger: MoneyLedger;
  readonly request: typeof fetch;
  readonly results: string;
  readonly signal: AbortSignal;
}

export const realRunName = (model: string, part: string, tool: string) =>
  `${model}-${part}-${tool}`;

type Bench = Awaited<ReturnType<typeof agentBench>>;

export interface RealBooks {
  readonly listed: () => Promise<
    { readonly reservedAtomic: string } | undefined
  >;
  readonly rows: () => Promise<
    readonly { readonly state: string; readonly depositAtomic: string }[]
  >;
  readonly replacedAtomic: () => Promise<bigint>;
  readonly money: () => Promise<bigint>;
}
const booksOf = ({ host, buyer, listed, money }: Bench): RealBooks => ({
  listed,
  rows: async () => (await cliE2eMoney(host, buyer)).rows,
  replacedAtomic: async () =>
    (await buyer.pool()).reduce(
      (total, entry) => total + BigInt(entry.priorSpentAtomic ?? '0'),
      0n,
    ),
  money,
});

export async function chargeProblem(
  books: Omit<RealBooks, 'replacedAtomic'>,
): Promise<string | undefined> {
  try {
    await cliE2eUntil(
      async () =>
        (await books.listed())?.reservedAtomic === '0' &&
        (await books.rows()).every(
          ({ state }) => state !== BUYER_CHANNEL_STATES.RECHARGING,
        )
          ? true
          : undefined,
      () => undefined,
      'the last question and the last recharge are settled',
      REAL_RUN.releaseMs,
    );
    await books.money();
    return undefined;
  } catch (error) {
    return error instanceof AssertionError
      ? error.message
      : 'The charge could not be read';
  }
}

export async function situationResult(
  situation: RealSituation | undefined,
  books: Pick<RealBooks, 'rows' | 'replacedAtomic'>,
  happened: Omit<SituationSeen, 'deposits' | 'replacedAtomic'>,
) {
  if (!situation) return { untested: null, blocking: [] };
  const channels = await Promise.all([
    books.rows(),
    books.replacedAtomic(),
  ]).catch(() => undefined);
  if (!channels)
    return { untested: null, blocking: ['The channels could not be read'] };
  const [rows, replacedAtomic] = channels;
  const seen = {
    ...happened,
    deposits: rows.map((row) => BigInt(row.depositAtomic)),
    replacedAtomic,
  };
  const problem = situation.blocking?.(seen);
  return {
    untested: situation.untested(seen) ?? null,
    blocking: problem === undefined ? [] : [problem],
  };
}

const oneLine = (message: string) => message.split(/\s*[\n{]/)[0]!;

const failureOf = ({ status = 0 }: RealCall) =>
  status >= 400 ? `status ${status}` : 'an unfinished answer';

export async function realRun(options: RealRunOptions): Promise<RealResult> {
  const { agent, model, round, situation, ledger, signal } = options;
  const before = ledger.total();
  const files = await model.tokenizer?.();
  const tokenizer = files && (await cliE2eTokenizer(files.artifacts, model.id));
  const provider = await realProvider({
    ...options,
    ...(files && {
      meter: createModelTokenizer(files.artifacts, files.pin),
    }),
    oneTool: situation?.oneTool,
  });
  const closeEngine = async () => {
    await provider.close();
    await tokenizer?.close();
  };
  const bench = await agentBench(agent, {
    ...(tokenizer && { tokenizerEnv: tokenizer.env }),
    engine: () => Promise.resolve(provider),
    engineToken: provider.token,
    model,
    hostMs: REAL_RUN.hostMs,
    prompt: (task) => realPrompt(task, situation?.firstPart),
    prepareTask: async (cwd) => {
      await writeRealTask(cwd);
      await situation?.prepare?.(cwd, model.id);
    },
    profile: realSandbox,
    ...situation?.bench,
  }).catch(async (error: unknown) => {
    await closeEngine();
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
    const books = booksOf(bench);
    const charge = await chargeProblem(books);
    const { untested, blocking: replaced } = await situationResult(
      situation,
      books,
      {
        questions: questions(bench.gateway),
        compactions: measured.compactions,
      },
    );
    const stopped = provider.stopped() ?? null;
    const failed = provider.calls.filter((call) => call.failed);
    const blocking = [
      ...(charge === undefined
        ? []
        : [`The charge is not exact: ${oneLine(charge)}`]),
      ...realBlocking({
        gateway: bench.gateway,
        calls: provider.calls,
        measured,
        stopped,
        waitMs: situation?.waitMs,
      }),
      ...replaced,
    ];
    const unmeasured = provider.calls.filter(
      ({ paid }) => paid.most[0] > 0 && paid.least[0] === 0,
    );
    const ended = run.code === 0 && !run.timedOut;
    const notes = [
      ...(ended || stopped !== null
        ? []
        : [
            run.timedOut
              ? 'The tool did not finish in time'
              : `The tool ended with code ${run.code}`,
          ]),
      ...(failed.length
        ? [
            `OpenRouter failed ${failed.length} times (${[...new Set(failed.map(failureOf))].join(', ')})`,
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
      situation: situation?.name ?? null,
      untested,
      passed:
        ended && stopped === null && untested === null && blocking.length === 0,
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
      providerFailures: failed.length,
      compactions: measured.compactions,
      correct: checked.correct && checked.testsUnchanged,
      usd: ledger.total() - before,
    };
    const folder = join(
      options.results,
      realRunName(model.id, situation?.name ?? String(round), agent.tool),
    );
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const clean = (text: string) => text.replaceAll(options.key, '<key>');
    const save = (name: string, text: string) =>
      writeFile(join(folder, name), clean(text), { mode: 0o600 });
    await save('output.txt', run.output);
    await save('last-request.json', bench.gateway.requests.at(-1)?.body ?? '');
    await save('hidden-tests.txt', checked.tests);
    if (charge !== undefined) await save('charge.txt', charge);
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
    await bench.close().finally(() => tokenizer?.close());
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
    const whole = saved.stopped === null || saved.stopped === REAL_STOPS.CALLS;
    const elsewhere = saved.untested !== null || saved.providerFailures > 0;
    const known = saved.passed || saved.blocking.length > 0;
    return known || (whole && !elsewhere) ? saved : undefined;
  } catch {
    return undefined;
  }
}
