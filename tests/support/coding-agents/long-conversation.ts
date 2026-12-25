import assert from 'node:assert/strict';

import { FREE_EXECUTION } from '@gyblos/protocol/constants';

import type { GatewayRequest } from './gateway';
import { callOfEach, questions } from './measure';
import { assertStepLog, codingAgentScenario, logStep } from './scenarios';
import type { CodingAgent } from './tools';

const STEPS = 16;
const STEP_BYTES = 28_000;
const LINE = 'const value = readFile(path, options); // one more line';

export const conversationFull = ({
  status,
  body,
  failure = '',
}: GatewayRequest) =>
  status === 400 &&
  Buffer.byteLength(body) > FREE_EXECUTION.inputBytes &&
  failure.includes(`at most ${FREE_EXECUTION.inputBytes} bytes`) &&
  failure.includes('"gyblos_never_sent":true');

export function longConversationScenario(agent: CodingAgent) {
  assert.ok(
    STEPS * STEP_BYTES > FREE_EXECUTION.inputBytes,
    'The steps no longer fill a conversation',
  );
  codingAgentScenario(
    {
      name: 'a long conversation is compacted and the task ends',
      timeoutMs: 240_000,
      script: (step) =>
        step <= STEPS
          ? `${logStep(step)}; yes '${LINE}' | head -c ${STEP_BYTES}`
          : undefined,
      mayRefuse: conversationFull,
      check: ([run], measured, { gateway, engine }) => {
        assertStepLog(run!, STEPS);
        const asked = questions(gateway);
        const calls = callOfEach(asked, engine.calls);
        assert.equal(calls.size, engine.calls.length, 'A call has no question');
        assert.deepEqual(
          asked
            .filter(({ status, failure }) => status === 200 && failure)
            .map(({ failure }) => failure),
          [],
          'An answer was lost',
        );
        assert.deepEqual(
          asked.filter(
            (request) => !calls.has(request) && !conversationFull(request),
          ),
          [],
          'A question has no answer and no reason',
        );
        assert.equal(measured.closedByTool, 0);
        assert.ok(measured.compactions > 0, 'The tool never compacted');
        for (const [index, request] of asked.entries())
          if (conversationFull(request))
            assert.ok(
              calls.get(asked[index + 1]!)?.compaction,
              'A full conversation is not followed by a compaction',
            );
        const steps = engine.calls.filter((call) => !call.compaction);
        assert.deepEqual(
          steps.map(({ step }) => step),
          Array.from({ length: STEPS + 1 }, (_, index) => index + 1),
          'Every step is asked once',
        );
        for (const [index, call] of engine.calls.entries()) {
          const next = engine.calls[index + 1];
          if (!call.compaction || next?.compaction) continue;
          const before = engine.calls
            .slice(0, index)
            .filter((other) => !other.compaction)
            .at(-1);
          assert.ok(next && before, 'A compaction ends the task');
          assert.ok(next.input < before.input, 'The compaction freed no room');
        }
        return `${measured.compactions} questions to compact, ${asked.filter(conversationFull).length} refused as full`;
      },
    },
    [agent],
  );
}
