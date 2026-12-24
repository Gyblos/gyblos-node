import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { RequestTimingPhase } from '@gyblos/runtime/constants';
import type { DiagnosticTiming } from '@gyblos/runtime/diagnostics';

import { chatQuestions } from '../support/cli-e2e-chat';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { CLI_E2E_OFFERS, cliE2eHost } from '../support/cli-e2e-host';
import { CONTRACT_TEXT } from '../support/engine-contract';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const ANSWER = CONTRACT_TEXT.join('');
const FREE_QUESTION = 'synthetic free question';
const PAID_QUESTION = 'synthetic paid question';
const SUMMARY = /^Timing: \d+ ms total via \S+; .*channel-open \d+ ms/m;

function jsonTiming(stdout: string): DiagnosticTiming {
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

function assertPhases(
  timing: DiagnosticTiming,
  phases: readonly RequestTimingPhase[],
) {
  const recorded = timing.steps.map((step) => step.phase);
  for (const phase of phases)
    assert.ok(recorded.includes(phase), JSON.stringify(timing));
  for (const step of timing.steps)
    assert.equal(step.code, 'STEP_OK', JSON.stringify(timing));
  assert.ok(Number.isSafeInteger(timing.totalMs) && timing.totalMs >= 0);
}

void test(
  'gyblos buyer chat --timing prints the request phases of a free answer (JSON) and of a paid answer that opens its channel (summary line)',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const free = await host.seller(CLI_E2E_OFFERS.FREE);
      const paid = await host.seller();
      const buyer = await host.buyer([free, paid]);

      const freeChat = await buyer.run(
        ['buyer', 'chat', '--json', '--timing', '--seller', free.role.nodeId],
        chatQuestions(FREE_QUESTION),
      );
      assert.equal(freeChat.code, 0, freeChat.stderr);
      const freeTiming = jsonTiming(freeChat.stdout);
      assertPhases(freeTiming, [
        'dispatch',
        'first-byte',
        'generation',
        'close',
      ]);
      assert.equal(freeChat.stdout.includes(FREE_QUESTION), false);
      assert.equal(JSON.stringify(freeTiming).includes(ANSWER), false);

      const paidChat = await buyer.run(
        ['buyer', 'chat', '--timing', '--seller', paid.role.nodeId],
        chatQuestions(PAID_QUESTION, PAID_QUESTION),
      );
      assert.equal(paidChat.code, 0, paidChat.stderr);
      assert.equal(paidChat.stdout.includes(PAID_QUESTION), false);
      const summaries = paidChat.stdout
        .split('\n')
        .filter((line) => line.startsWith('Timing: '));
      assert.equal(summaries.length, 2, paidChat.stdout);
      assert.match(summaries[0]!, SUMMARY);
      for (const summary of summaries)
        for (const phase of ['dispatch', 'first-byte', 'generation', 'close'])
          assert.match(summary, new RegExp(`${phase} \\d+ ms`));
      assert.match(summaries[1]!, /channel-check \d+ ms/);
      assert.match(summaries[0]!, /rpc-read \d+ ms \(\d+×\)/);
      assert.doesNotMatch(summaries[1]!, /rpc-read/);
      assert.equal(host.chain.errors().length, 0);
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
