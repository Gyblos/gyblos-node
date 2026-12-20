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
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const LATENCY = { chainReadMs: 100, sellerMessageMs: 50 } as const;

const BUDGET = {
  free: { firstTextMs: 1_000, chainReads: 0 },
  cold: { firstTextMs: 10_000, chainReads: 52 },
  warm: { firstTextMs: 4_000, chainReads: 20 },
} as const;

type Scenario = keyof typeof BUDGET;

interface Sample {
  firstTextMs: number;
  derivedFirstTextMs: number;
  chainReads: number;
  buyerReads: number;
  timedReads: number;
  rpcReads: number;
  methods: string;
  phases?: string;
}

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
      const buyerLog = async () =>
        (await buyer.chainLog()).split('\n').filter((line) => line !== '');

      const measure = async (
        seller: { role: { nodeId: string } },
        question: string,
      ): Promise<Sample> => {
        const chainBefore = readCalls();
        const logBefore = (await buyerLog()).length;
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
          timedReads: added.filter((line) => line.startsWith('timed ')).length,
          rpcReads: rpcReadsOf(timing),
          methods: added.join(' | '),
          phases: `${timing.steps.map((step) => `${step.phase}:${step.durationMs}`).join(' ')} total=${timing.totalMs}`,
        };
      };

      const samples: Record<Scenario, Sample> = {
        free: await measure(free, 'latency free question'),
        cold: await measure(paid, 'latency cold question'),
        warm: await measure(paid, 'latency warm question'),
      };
      t.diagnostic(JSON.stringify({ latency: LATENCY, samples }));
      for (const scenario of Object.keys(BUDGET) as Scenario[]) {
        const sample = samples[scenario];
        const budget = BUDGET[scenario];
        assert.equal(
          sample.rpcReads,
          sample.timedReads,
          `${scenario}: rpc-read counts ${sample.rpcReads} of ${sample.timedReads} chain reads made inside the request`,
        );
        assert.equal(
          sample.firstTextMs,
          sample.derivedFirstTextMs,
          `${scenario}: firstTextMs is not the total minus generation and close`,
        );
        assert.ok(
          sample.firstTextMs <= budget.firstTextMs,
          `${scenario}: time to first text ${sample.firstTextMs} ms is over ${budget.firstTextMs} ms`,
        );
        assert.ok(
          sample.chainReads <= budget.chainReads,
          `${scenario}: ${sample.chainReads} chain reads are over ${budget.chainReads}`,
        );
      }
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
