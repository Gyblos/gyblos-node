import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { answersAfterUnconfirmed } from '../support/cli-e2e-last-answer';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};
for (const caller of ['the owner', 'an API key'] as const)
  void test(
    `${caller} is answered on a new channel after the buyer died before its last payment reached the seller, which closed`,
    options,
    () => answersAfterUnconfirmed({ caller, ends: 'dies', collected: false }),
  );
void test(
  'the owner is answered on a new channel after the buyer died before it knew that the seller collected its last payment',
  options,
  () =>
    answersAfterUnconfirmed({
      caller: 'the owner',
      ends: 'dies',
      collected: true,
    }),
);
