import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { paysAfterEarlierRecord } from '../support/cli-e2e-slow-opening';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

void test(
  'a buyer an earlier version left with a recorded opening without its request pays every seller when it starts again',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
  () => paysAfterEarlierRecord(false),
);
