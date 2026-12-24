import assert from 'node:assert/strict';
import { test } from 'node:test';

import { NATIVE_CAPABILITY } from '../native-runtime';
import { AGENT_BENCH, agentBench, STEP_LOG, stepsLogged } from './bench';
import { scriptedEngine, type AgentEngineOptions } from './engine';
import { loopbackMissing } from './loopback';
import { agentMissing, CODING_AGENTS, type CodingAgent } from './tools';

type Bench = Awaited<ReturnType<typeof agentBench>>;
type Run = Awaited<ReturnType<Bench['run']>>;

export interface AgentScenario extends AgentEngineOptions {
  readonly name: string;
  readonly tasks?: readonly string[];
  readonly timeoutMs: number;
  readonly pauseMs?: number;
  readonly mayStop?: boolean;
  readonly check: (
    runs: readonly Run[],
    measured: ReturnType<Bench['measured']>,
    bench: Bench,
  ) => void | Promise<void>;
}

export const skipped = (agent: CodingAgent) =>
  agentMissing(agent) || loopbackMissing() || NATIVE_CAPABILITY.transportSkip;

export function codingAgentScenario(scenario: AgentScenario) {
  for (const agent of Object.values(CODING_AGENTS))
    void test(
      `${agent.tool}: ${scenario.name}`,
      { skip: skipped(agent), timeout: AGENT_BENCH.caseMs },
      async (t) => {
        const bench = await agentBench(agent, {
          engine: (stepsDone) => scriptedEngine(scenario, stepsDone),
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
          await scenario.check(runs, measured, bench);
          assert.deepEqual(measured.refused, {}, shown());
          assert.ok(
            measured.firstAnswerMs < AGENT_BENCH.firstAnswerMs,
            `The first answer took ${measured.firstAnswerMs} ms\n${shown()}`,
          );
          const pause = Math.max(
            measured.pauseMs.max,
            measured.toolBetweenStepsMs.max,
          );
          assert.ok(
            pause < (scenario.pauseMs ?? AGENT_BENCH.pauseMs),
            `A pause of ${pause} ms between two steps\n${shown()}`,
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
