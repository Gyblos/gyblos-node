import { test } from 'node:test';

import { answersAfterSellerClose } from '../support/cli-e2e-answered-once';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a question from an API key on a channel its seller has just closed is answered on a new channel',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  () => answersAfterSellerClose('an API key', '3'),
);
