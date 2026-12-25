import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import {
  answersPastTheRequestLimit,
  CHANNEL_REQUESTS_OPTIONS,
} from '../support/cli-e2e-channel-requests';
import { CLI_E2E_SLOW } from '../support/cli-e2e-slow';

void test(
  'questions from an API key are answered when the chain confirms the close after the buyer stopped waiting for its seller',
  CHANNEL_REQUESTS_OPTIONS,
  () =>
    answersPastTheRequestLimit('an API key', {
      sellerCloses: true,
      finalMs: BATCH_SESSION_DEFAULTS.operationMs - CLI_E2E_SLOW.landMs,
    }),
);
