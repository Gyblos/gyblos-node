import assert from 'node:assert/strict';
import { test } from 'node:test';

import { NATIVE_CAPABILITY } from '../native-runtime';
import {
  AGENT_BENCH,
  agentBench,
  STEP_LOG,
  stepsLogged,
  type AgentBenchOptions,
} from './bench';
import { scriptedEngine, type AgentEngineOptions } from './engine';
import type { GatewayRequest } from './gateway';
import { loopbackMissing } from './loopback';
import { refusal, refusedQuestions, waitsOfGyblos } from './measure';
import { agentMissing, CODING_AGENTS, type CodingAgent } from './tools';

type ScriptedEngine = Awaited<ReturnType<typeof scriptedEngine>>;
type Bench = Awaited<ReturnType<typeof agentBench<ScriptedEngine>>>;
type Run = Awaited<ReturnType<Bench['run']>>;

export interface AgentScenario
  extends
    AgentEngineOptions,
    Pick<AgentBenchOptions<never>, 'offer' | 'price' | 'args' | 'prepareTask'> {
  readonly name: string;
  readonly tasks?: readonly string[];
  readonly timeoutMs: number;
  readonly mayStop?: boolean;
  readonly mayRefuse?: (question: GatewayRequest) => boolean;
  readonly check: (
    runs: readonly Run[],
    measured: ReturnType<Bench['measured']>,
    bench: Bench,
  ) => string | void | Promise<string | void>;
}

export const skipped = (agent: CodingAgent) =>
  agentMissing(agent) || loopbackMissing() || NATIVE_CAPABILITY.transportSkip;

export function codingAgentScenario(
  scenario: AgentScenario,
  agents: readonly CodingAgent[] = Object.values(CODING_AGENTS),
) {
  for (const agent of agents)
    void test(
      `${agent.tool}: ${scenario.name}`,
      { skip: skipped(agent), timeout: AGENT_BENCH.caseMs },
      async (t) => {
        const bench = await agentBench(agent, {
          engine: (stepsDone) => scriptedEngine(scenario, stepsDone),
          offer: scenario.offer,
          price: scenario.price,
          args: scenario.args,
          prepareTask: scenario.prepareTask,
        });
        try {
          const began = performance.now();
          const runs = await Promise.all(
            (scenario.tasks ?? ['1']).map((task) =>
              bench.run(task, scenario.timeoutMs),
            ),
          );
          const measured = bench.measured(
            scenario.name,
            performance.now() - began,
          );
          t.diagnostic(JSON.stringify(measured));
          const shown = () =>
            `${JSON.stringify(measured, null, 1)}\n${runs.map((run) => run.output.slice(-1500)).join('\n---\n')}`;
          const ends = runs.map((run) => [
            run.code,
            run.timedOut,
            run.finished,
          ]);
          if (scenario.mayStop) t.diagnostic(`ended ${JSON.stringify(ends)}`);
          assert.ok(!runs.some((run) => run.timedOut), shown());
          if (!scenario.mayStop)
            assert.deepEqual(
              ends,
              runs.map(() => [0, false, true]),
              shown(),
            );
          const note = await scenario.check(runs, measured, bench);
          if (note) t.diagnostic(note);
          assert.deepEqual(
            refusedQuestions(bench.gateway)
              .filter((question) => !scenario.mayRefuse?.(question))
              .map(refusal),
            [],
            shown(),
          );
          assert.ok(
            measured.firstAnswerMs < AGENT_BENCH.firstAnswerMs,
            `The first answer took ${measured.firstAnswerMs} ms\n${shown()}`,
          );
          assert.deepEqual(
            waitsOfGyblos(measured, AGENT_BENCH.hangMs),
            [],
            shown(),
          );
          assert.deepEqual(measured.outside, [], 'Requests outside loopback');
          t.diagnostic(`charged ${await bench.money()} atomic USDC`);
        } finally {
          await bench.close();
        }
      },
    );
}

export function assertToolResults(bench: Bench, steps: number) {
  for (const task of new Set(bench.engine.calls.map((call) => call.task)))
    assert.deepEqual(
      bench.engine.calls
        .filter((call) => call.task === task)
        .map((call) => call.toolResults),
      Array.from({ length: steps + 1 }, (_, index) => index),
    );
}
export function assertStepLog(run: Run, steps: number) {
  assert.deepEqual(
    stepsLogged(run.cwd),
    Array.from({ length: steps }, (_, index) => `step ${index + 1}`),
  );
}
export const logStep = (step: number) => `echo step ${step} >> ${STEP_LOG}`;
