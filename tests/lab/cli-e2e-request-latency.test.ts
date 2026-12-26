import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

import { chatQuestions } from '../support/cli-e2e-chat';
import {
  CLI_E2E,
  CLI_E2E_ENV,
  CLI_E2E_WRITE_METHODS,
} from '../support/cli-e2e-constants';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import {
  LATENCY_BUDGET,
  latencyFailures,
  SLOW_CHAIN_LATENCY_BUDGET,
  type LatencySample,
  type LatencyScenario,
} from '../support/cli-e2e-latency-budget';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const LATENCY = {
  chainReadMs: 100,
  sellerMessageMs: 50,
  pollMs: 10 * CLI_E2E.caseMs,
} as const;

function derivedFirstTextMs(timing: DiagnosticTiming) {
  const spent = (phase: string) =>
    timing.steps
      .filter((step) => step.phase === phase)
      .reduce((sum, step) => sum + step.durationMs, 0);
  return timing.totalMs - spent('generation') - spent('close');
}

function rpcReadsOf(timing: DiagnosticTiming) {
  return timing.steps
    .filter((step) => step.phase === 'rpc-read')
    .reduce((sum, step) => sum + (step.count ?? 1), 0);
}

function timingOf(stdout: string): DiagnosticTiming {
  const document = JSON.parse(
    stdout
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .at(-1) ?? 'null',
  ) as { ok: boolean; data?: { timing?: DiagnosticTiming | null } };
  assert.equal(document.ok, true, stdout);
  assert.ok(document.data?.timing, stdout);
  return document.data.timing;
}

void test(
  'a free, a cold paid and a warm paid answer keep their time to first text and chain reads within the recorded latency budget',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async (t) => {
    const host = await cliE2eHost({
      [CLI_E2E_ENV.chainReadMs]: String(LATENCY.chainReadMs),
      [CLI_E2E_ENV.sellerMessageMs]: String(LATENCY.sellerMessageMs),
      [CLI_E2E_ENV.pollMs]: String(LATENCY.pollMs),
    });
    try {
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      const paid = await host.seller();
      const buyer = await host.buyer([free, paid]);
      const readCalls = () =>
        [...host.chain.calls()].reduce(
          (sum, [method, count]) =>
            CLI_E2E_WRITE_METHODS.includes(method) ? sum : sum + count,
          0,
        );
      const linesOf = async (log: () => Promise<string>) =>
        (await log()).split('\n').filter((line) => line !== '');
      const buyerLog = () => linesOf(buyer.chainLog);
      const sellerReads = async () =>
        (await linesOf(free.chainLog)).length +
        (await linesOf(paid.chainLog)).length;

      const measure = async (
        seller: { role: { nodeId: string } },
        question: string,
      ): Promise<LatencySample> => {
        const chainBefore = readCalls();
        const logBefore = (await buyerLog()).length;
        const sellerBefore = await sellerReads();
        const chat = await buyer.run(
          [
            'buyer',
            'chat',
            '--json',
            '--timing',
            '--seller',
            seller.role.nodeId,
          ],
          chatQuestions(question),
        );
        assert.equal(chat.code, 0, chat.stderr);
        const added = (await buyerLog()).slice(logBefore);
        const timing = timingOf(chat.stdout);
        return {
          firstTextMs: timing.firstTextMs ?? Number.NaN,
          derivedFirstTextMs: derivedFirstTextMs(timing),
          chainReads: readCalls() - chainBefore,
          buyerReads: added.length,
          sellerReads: (await sellerReads()) - sellerBefore,
          timedReads: added.filter((line) => line.startsWith('timed ')).length,
          rpcReads: rpcReadsOf(timing),
        };
      };

      const samples: Record<LatencyScenario, LatencySample> = {
        free: await measure(free, 'latency free question'),
        cold: await measure(paid, 'latency cold question'),
        warm: await measure(paid, 'latency warm question'),
      };
      t.diagnostic(JSON.stringify({ latency: LATENCY, samples }));
      assert.deepEqual(
        latencyFailures(
          samples,
          CLI_E2E.slowChain ? SLOW_CHAIN_LATENCY_BUDGET : LATENCY_BUDGET,
        ),
        [],
      );
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
