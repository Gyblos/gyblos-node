import assert from 'node:assert/strict';

import {
  assertStepLog,
  codingAgentScenario,
  logStep,
} from '../support/coding-agents/scenarios';

const STEPS = 16;
const INPUT_BYTES = 262_144;
const PART = Array.from(
  { length: 200 },
  (_, line) => `${line} `.padEnd(69, 'some words ') + '\n',
).join('');

codingAgentScenario({
  name: 'a conversation over 256 KiB is compacted and goes on',
  timeoutMs: 180_000,
  expectedRefusal: '400 context_length_exceeded',
  script: (step) =>
    step <= STEPS
      ? `cat > part${step}.txt <<'END'\n${PART}END\n${logStep(step)}\ncat part${step}.txt`
      : undefined,
  check: ([run], measured, { engine }) => {
    assertStepLog(run!, STEPS);
    const added = engine.calls.map((call, index) =>
      Math.max(0, call.bytes - (engine.calls[index - 1]?.bytes ?? 0)),
    );
    const total = added.reduce((sum, bytes) => sum + bytes, 0);
    assert.ok(total > INPUT_BYTES, `Only ${total} bytes of conversation`);
    assert.ok(measured.compactions > 0, 'The tool never compacted');
  },
});
