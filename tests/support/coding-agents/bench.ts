import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { ROUTES } from '@gyblos/config';
import { FREE_OUTPUT_TOKENS } from '@gyblos/config/limits';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import type { BuyerBusyPolicy } from '@gyblos/core/constants';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { cliE2eApiKey } from '../cli-e2e-ask';
import { CLI_E2E_ENV } from '../cli-e2e-constants';
import { cliE2eHost } from '../cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../cli-e2e-money';
import { cliE2eRun } from '../cli-e2e-process';
import { CLI_E2E_MODEL, cliE2eBuyerInitAnswers } from '../cli-e2e-setup';
import { cliE2eSlow } from '../cli-e2e-slow';
import { cliE2eUntil } from '../cli-e2e-wait';
import { FAKE_OPENAI_MODEL } from '../fake-openai';
import {
  scriptedEngine,
  taskFinished,
  taskOf,
  taskPrompt,
  type AgentScript,
} from './engine';
import { agentGateway, type GatewayRequest } from './gateway';
import { LOOPBACK_PATH, onlyLoopback } from './loopback';
import {
  AGENT_KEY_ENV,
  agentBinary,
  agentVersion,
  shellSettings,
  type CodingAgent,
} from './tools';

export const AGENT_BENCH = {
  contextTokens: 262_144,
  seller: { input: '0.36', output: '1.45' },
  buyerPerMillion: { input: 374_400n, output: 1_508_000n },
  funded: 50_000_000n,
  keyLimit: '20000000',
  hostMs: 600_000,
  caseMs: 300_000,
  pauseMs: 10_000,
  firstAnswerMs: 60_000,
} as const;

const MILLION = 1_000_000n;
const GENERATES: readonly string[] = [
  ROUTES.inference,
  '/v1/messages',
  '/v1/responses',
];

export const STEP_LOG = 'log.txt';
export function stepsLogged(cwd: string): string[] {
  try {
    return readFileSync(join(cwd, STEP_LOG), 'utf8').split('\n').slice(0, -1);
  } catch {
    return [];
  }
}

const refusal = ({ status, failure = '' }: GatewayRequest) =>
  failure.includes('prompt is too long')
    ? `${status} ${BUYER_API.CONTEXT_LENGTH_EXCEEDED}`
    : `${status} ${/"code":"([^"]+)"/.exec(failure)?.[1] ?? failure}`;
const counted = (names: readonly string[]) =>
  Object.fromEntries(
    names.map((name) => [name, names.filter((same) => same === name).length]),
  );
const middle = (values: readonly number[]) =>
  [...values].sort((left, right) => left - right)[
    Math.floor(values.length / 2)
  ] ?? 0;
const spread = (values: readonly number[]) => ({
  median: Math.round(middle(values)),
  max: Math.round(Math.max(0, ...values)),
});

export interface AgentBenchOptions {
  readonly script: AgentScript;
  readonly answerMs?: number;
  readonly charactersPerToken?: number;
  readonly perMinute?: number;
  readonly onBusy?: BuyerBusyPolicy;
}

export async function agentBench(
  agent: CodingAgent,
  options: AgentBenchOptions,
) {
  const host = await cliE2eHost({}, undefined, undefined, AGENT_BENCH.hostMs);
  const closing: (() => Promise<unknown>)[] = [host.close];
  const close = async () => {
    const failures: unknown[] = [];
    for (const step of closing.reverse())
      await step().catch((error: unknown) => failures.push(error));
    if (failures.length) throw new AggregateError(failures, 'Cleanup failed');
  };
  try {
    const folder = await mkdtemp('/tmp/gyblos-agent-');
    closing.push(() => rm(folder, { recursive: true, force: true }));
    const workOf = (task: string) => join(folder, `task-${task}`);
    const engine = await scriptedEngine(
      options,
      (task) => stepsLogged(workOf(task)).length,
    );
    const seller = await host.seller(
      undefined,
      undefined,
      undefined,
      undefined,
      {
        engine,
        config: (indexUrl, engineUrl) =>
          [
            'version = 1',
            '[node]',
            'network = "mainnet"',
            '[discovery]',
            'publish = true',
            `url = "${indexUrl}"`,
            '[[offers]]',
            `model = "${CLI_E2E_MODEL}"`,
            'reasoning = ["off"]',
            `engine = { kind = "openai", url = "${engineUrl}", upstream_model = "${FAKE_OPENAI_MODEL}", context_tokens = ${AGENT_BENCH.contextTokens} }`,
            `price = { input_per_mtok = "${AGENT_BENCH.seller.input}", output_per_mtok = "${AGENT_BENCH.seller.output}", currency = "USDC" }`,
            ...(options.perMinute === undefined
              ? []
              : ['[limits]', `requests_per_minute = ${options.perMinute}`]),
            '',
          ].join('\n'),
      },
    );
    const answers = cliE2eBuyerInitAnswers(
      seller.role,
      host.index.baseUrl,
      host.registry.url,
    );
    const { onBusy } = options;
    const patience = (config: BuyerSelectionConfig) => {
      if (onBusy) config.routing = parseBuyerRoutingPolicy({ onBusy });
    };
    const buyer = await host.buyer([seller], patience, {
      usdcAtomic: AGENT_BENCH.funded,
      answers: answers.map((answer) =>
        answer === '64' ? String(FREE_OUTPUT_TOKENS.default) : answer,
      ),
    });
    await buyer.start();
    const key = await cliE2eApiKey(buyer, AGENT_BENCH.keyLimit);
    const gateway = await agentGateway(buyer.url, join(folder, 's'));
    closing.push(gateway.close);
    const prepared = join(folder, 'home');
    await mkdir(prepared);
    await agent.prepare?.(prepared);
    const settings = await cliE2eUntil(
      async () => {
        const run = await cliE2eRun(
          [
            'buyer',
            'agent',
            agent.tool,
            ...(agent.writes ? ['--write'] : []),
            '--token-env',
            AGENT_KEY_ENV,
          ],
          {
            cwd: prepared,
            env: {
              ...buyer.env,
              HOME: prepared,
              [CLI_E2E_ENV.buyerPort]: String(gateway.port),
            },
          },
        );
        assert.equal(run.code, 0, run.stderr);
        return run.stderr === '' ? run : undefined;
      },
      () => buyer.current().finished()?.stderr,
      'settings with the context size of the seller',
    );
    const shell = agent.writes
      ? undefined
      : await shellSettings(prepared, settings.stdout);
    cliE2eSlow(host);

    const run = async (task: string, timeoutMs: number) => {
      const cwd = workOf(task);
      await mkdir(cwd);
      const home = join(folder, `home-${task}`);
      await cp(prepared, home, { recursive: true });
      const program = [agentBinary(agent), ...agent.args(taskPrompt(task))];
      const outcome = await onlyLoopback(
        shell
          ? ['/bin/sh', '-c', '. "$0" && exec "$@"', shell, ...program]
          : program,
        {
          cwd,
          gateway,
          timeoutMs,
          env: {
            HOME: home,
            PATH: LOOPBACK_PATH,
            SHELL: '/bin/sh',
            TERM: 'dumb',
            TMPDIR: folder,
            HTTP_PROXY: gateway.origin,
            HTTPS_PROXY: gateway.origin,
            NO_PROXY: '127.0.0.1,localhost',
            [AGENT_KEY_ENV]: key.secret,
            ...agent.env,
          },
        },
      );
      return {
        ...outcome,
        output: `${outcome.stdout}\n${outcome.stderr}`.replaceAll(
          key.secret,
          '<key>',
        ),
        cwd,
        finished: outcome.stdout.includes(taskFinished(task)),
      };
    };

    const measured = (scenario: string, totalMs: number) => {
      const generated = gateway.requests.filter((request) =>
        GENERATES.includes(request.path),
      );
      const refused = generated.filter(
        (request) => request.status !== 200 && !request.closedByTool,
      );
      const tasks = new Map<string, GatewayRequest[]>();
      for (const request of generated) {
        const task = taskOf(request.body) ?? 'unknown';
        tasks.set(task, [...(tasks.get(task) ?? []), request]);
      }
      const added: number[] = [];
      const opening: number[] = [];
      const waits: number[] = [];
      const pauses: number[] = [];
      let retries = 0;
      const retried: string[] = [];
      for (const [task, requests] of tasks) {
        const calls = engine.calls.filter((call) => call.task === task);
        let answered = false;
        for (const [index, request] of requests.entries()) {
          const next = requests[index + 1];
          if (next && refused.includes(request)) {
            retries++;
            retried.push(
              `asked to wait ${request.retryAfter ?? 'nothing'} s, waited ${((next.startedAt - (request.endedAt ?? request.startedAt)) / 1000).toFixed(1)} s`,
            );
          }
          if (next && request.endedAt !== undefined)
            waits.push(next.startedAt - request.endedAt);
          const call = calls.find(
            (candidate) =>
              candidate.startedAt >= request.startedAt &&
              candidate.startedAt <= (request.endedAt ?? Infinity),
          );
          if (!call || request.endedAt === undefined) continue;
          const asked = answered ? request : requests[0]!;
          const own =
            request.endedAt -
            asked.startedAt -
            ((call.endedAt ?? call.startedAt) - call.startedAt);
          (answered ? added : opening).push(own);
          answered = true;
        }
        for (const [index, call] of calls.entries()) {
          const next = calls[index + 1];
          if (next)
            pauses.push(next.startedAt - (call.endedAt ?? call.startedAt));
        }
      }
      return {
        tool: agent.tool,
        version: agentVersion(agent),
        scenario,
        totalMs: Math.round(totalMs),
        afterFirstAnswerMs: Math.round(
          Math.max(0, ...generated.map((request) => request.endedAt ?? 0)) -
            Math.min(
              ...generated.map((request) => request.endedAt ?? Infinity),
            ),
        ),
        engineCalls: engine.calls.length,
        compactions: engine.calls.filter((call) => call.compaction).length,
        largestRequestBytes: Math.max(
          0,
          ...generated.map((request) => Buffer.byteLength(request.body)),
        ),
        requests: generated.length,
        retries,
        retried,
        closedByTool: generated.filter((request) => request.closedByTool)
          .length,
        refused: counted(refused.map(refusal)),
        firstAnswerMs: spread(opening).max,
        addedPerStepMs: spread(added),
        toolBetweenStepsMs: spread(waits),
        pauseMs: spread(pauses),
        outside: gateway.outside,
      };
    };

    const money = async () => {
      const { buyerPerMillion: price } = AGENT_BENCH;
      const charged = engine.calls.reduce(
        (total, call) =>
          total +
          (BigInt(call.input) * price.input +
            BigInt(call.paidOutput) * price.output +
            MILLION -
            1n) /
            MILLION,
        0n,
      );
      const listed = await key.listed();
      assert.deepEqual(
        [listed?.spentAtomic, listed?.reservedAtomic],
        [String(charged), '0'],
        'key spend',
      );
      assertCliE2eMoney(await cliE2eMoney(host, buyer), {
        funded: AGENT_BENCH.funded,
        charged,
      });
      return charged;
    };
    return {
      host,
      seller,
      buyer,
      engine,
      gateway,
      run,
      measured,
      money,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
