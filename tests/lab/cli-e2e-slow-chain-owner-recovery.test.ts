import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { answersAfterUnconfirmed } from '../support/cli-e2e-last-answer';
import { answersAfterLostPart } from '../support/cli-e2e-lost-part';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const options = {
  skip: NATIVE_CAPABILITY.transportSkip,
  timeout: CLI_E2E.caseMs,
};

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

void test(
  'the owner is answered on a new channel after the buyer slept before a part of an answer it had paid reached the seller, which closed',
  options,
  () => answersAfterLostPart({ caller: 'the owner', ends: 'sleeps' }),
);
