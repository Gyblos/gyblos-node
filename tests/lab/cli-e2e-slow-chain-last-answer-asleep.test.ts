import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { answersAfterUnconfirmed } from '../support/cli-e2e-last-answer';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

for (const [what, collected] of [
  ['its last payment had not reached the seller', false],
  ['the seller had collected its last payment', true],
] as const)
  void test(
    `the owner is answered on a new channel after a computer slept for 11 minutes when ${what}`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    () =>
      answersAfterUnconfirmed({
        caller: 'the owner',
        ends: 'sleeps',
        collected,
      }),
  );
