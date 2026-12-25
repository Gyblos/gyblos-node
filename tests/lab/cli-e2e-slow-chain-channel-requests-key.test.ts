import { test } from 'node:test';

import {
  answersPastTheRequestLimit,
  CHANNEL_REQUESTS_OPTIONS,
} from '../support/cli-e2e-channel-requests';

void test(
  'questions from an API key are answered past the last one a channel takes, also when its seller closes it first',
  CHANNEL_REQUESTS_OPTIONS,
  () => answersPastTheRequestLimit('an API key', { sellerCloses: true }),
);
