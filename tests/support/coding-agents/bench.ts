import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { ROUTES } from '@gyblos/config';
import { FREE_OUTPUT_TOKENS } from '@gyblos/config/limits';

import { cliE2eApiKey } from '../cli-e2e-ask';
import { CLI_E2E_ENV } from '../cli-e2e-constants';
import { cliE2eHost } from '../cli-e2e-host';
import { assertCliE2eMoney, cliE2eMoney } from '../cli-e2e-money';
import { cliE2eRun } from '../cli-e2e-process';
import {
  CLI_E2E_MODEL,
  cliE2eBuyerInitAnswers,
  type CliE2eEngine,
} from '../cli-e2e-setup';
import { cliE2eSlow } from '../cli-e2e-slow';
import { cliE2eUntil } from '../cli-e2e-wait';
import { FAKE_OPENAI_MODEL } from '../fake-openai';
import { taskFinished, taskOf, taskPrompt, type EngineCall } from './engine';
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

const WITH_OWN_SERVER = [
  '"$1" serve --hostname 127.0.0.1 --port "$0" >/dev/null 2>&1 &',
  'until curl -s -o /dev/null "http://127.0.0.1:$0"',
  'do kill -0 $! || exit 1; sleep 0.2; done',
  'exec "$@"',
].join('\n');
const ENGINE_TOKEN_ENV = 'LAB_ENGINE_TOKEN';

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  server.close();
  await once(server, 'close');
  return address.port;
}
export const STEP_LOG = 'log.txt';
export function stepsLogged(cwd: string): string[] {
  try {
    return readFileSync(join(cwd, STEP_LOG), 'utf8').split('\n').slice(0, -1);
  } catch {
    return [];
  }
}

const refusal = ({ status, failure = '' }: GatewayRequest) =>
  `${status} ${/"code":"([^"]+)"/.exec(failure)?.[1] ?? failure}`;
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

interface AgentEngine extends CliE2eEngine {
  readonly calls: readonly EngineCall[];
}
export interface AgentBenchOptions<Engine extends AgentEngine> {
  readonly engine: (stepsDone: (task: string) => number) => Promise<Engine>;
  readonly model?: { readonly id: string; readonly custom: boolean };
  readonly engineToken?: string;
  readonly hostMs?: number;
  readonly depositAtomic?: bigint;
  readonly prompt?: (task: string) => string;
  readonly prepareTask?: (cwd: string) => Promise<void>;
  readonly profile?: (folder: string, ports: readonly number[]) => string;
}

export async function agentBench<Engine extends AgentEngine>(
  agent: CodingAgent,
  options: AgentBenchOptions<Engine>,
) {
  const {
    model = { id: CLI_E2E_MODEL, custom: false },
    engineToken,
    depositAtomic,
  } = options;
  const host = await cliE2eHost(
    engineToken === undefined ? {} : { [ENGINE_TOKEN_ENV]: engineToken },
    undefined,
    undefined,
    options.hostMs ?? AGENT_BENCH.hostMs,
  );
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
    const engine = await options.engine(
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
            `model = "${model.id}"`,
            ...(model.custom ? ['custom = true'] : []),
            'reasoning = ["off"]',
            `engine = { kind = "openai", url = "${engineUrl}", upstream_model = "${FAKE_OPENAI_MODEL}", context_tokens = ${AGENT_BENCH.contextTokens}${engineToken === undefined ? '' : `, api_key_env = "${ENGINE_TOKEN_ENV}"`} }`,
            `price = { input_per_mtok = "${AGENT_BENCH.seller.input}", output_per_mtok = "${AGENT_BENCH.seller.output}", currency = "USDC" }`,
            '',
          ].join('\n'),
      },
    );
    const answers = cliE2eBuyerInitAnswers(
      seller.role,
      host.index.baseUrl,
      host.registry.url,
    );
    const buyer = await host.buyer(
      [seller],
      (config) => {
        if (depositAtomic !== undefined)
          config.session = {
            ...config.session!,
            depositAtomic: String(depositAtomic),
          };
      },
      {
        usdcAtomic: AGENT_BENCH.funded,
        answers: answers.map((answer) => {
          if (answer === '64') return String(FREE_OUTPUT_TOKENS.default);
          return answer === CLI_E2E_MODEL ? model.id : answer;
        }),
      },
    );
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

    const run = async (
      task: string,
      timeoutMs: number,
      signal?: AbortSignal,
    ) => {
      const cwd = workOf(task);
      await mkdir(cwd);
      await options.prepareTask?.(cwd);
      const home = join(folder, `home-${task}`);
      await cp(prepared, home, { recursive: true });
      const port =
        options.profile && agent.ownServer ? await freePort() : undefined;
      const program = [
        agentBinary(agent),
        ...agent.args((options.prompt ?? taskPrompt)(task), model.id, port),
      ];
      const served =
        port === undefined
          ? program
          : ['/bin/sh', '-c', WITH_OWN_SERVER, String(port), ...program];
      const outcome = await onlyLoopback(
        shell
          ? ['/bin/sh', '-c', '. "$0" && exec "$@"', shell, ...program]
          : served,
        {
          cwd,
          gateway,
          timeoutMs,
          ...(signal && { signal }),
          ...(options.profile && {
            profile: options.profile(
              folder,
              port === undefined ? [gateway.port] : [gateway.port, port],
            ),
          }),
          env: {
            HOME: home,
            PATH: LOOPBACK_PATH,
            SHELL: '/bin/sh',
            TERM: 'dumb',
            TMPDIR: folder,
            TMPPREFIX: join(folder, 'zsh'),
            CLAUDE_CODE_TMPDIR: folder,
            npm_config_update_notifier: 'false',
            ...(port !== undefined && { OPENCODE_PASSWORD: randomUUID() }),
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
      for (const [task, requests] of tasks) {
        const calls = engine.calls.filter((call) => call.task === task);
        let answered = false;
        for (const [index, request] of requests.entries()) {
          const next = requests[index + 1];
          if (next && refused.includes(request)) retries++;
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
      const due = (bound: 'least' | 'most') =>
        engine.calls.reduce((total, { paid }) => {
          const [input, output] = paid[bound];
          return (
            total +
            (BigInt(input) * price.input +
              BigInt(output) * price.output +
              MILLION -
              1n) /
              MILLION
          );
        }, 0n);
      const listed = await key.listed();
      const charged = BigInt(listed?.spentAtomic ?? -1);
      assert.equal(listed?.reservedAtomic, '0', 'key reservation');
      assert.ok(
        charged >= due('least') && charged <= due('most'),
        `The key spent ${charged}, not ${due('least')} to ${due('most')}`,
      );
      const seen = await cliE2eMoney(host, buyer);
      const inOpenChannels = seen.rows
        .filter((row) => row.heldAtomic > 0n)
        .reduce((total, row) => total + BigInt(row.usedAtomic), 0n);
      assertCliE2eMoney(seen, {
        funded: AGENT_BENCH.funded,
        charged: seen.used,
        settled: charged - inOpenChannels,
      });
      return charged;
    };
    return {
      folder,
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
