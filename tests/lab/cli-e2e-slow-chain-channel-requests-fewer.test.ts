import { test } from 'node:test';

import {
  answersPastTheRequestLimit,
  CHANNEL_REQUESTS_OPTIONS,
} from '../support/cli-e2e-channel-requests';

void test(
  'questions from an API key are answered when their seller takes fewer in a channel than the buyer counts',
  CHANNEL_REQUESTS_OPTIONS,
  () => answersPastTheRequestLimit('an API key', { buyerCountsMore: true }),
);
