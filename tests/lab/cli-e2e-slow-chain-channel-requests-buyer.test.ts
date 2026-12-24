import { test } from 'node:test';

import {
  answersPastTheRequestLimit,
  CHANNEL_REQUESTS_OPTIONS,
} from '../support/cli-e2e-channel-requests';

void test(
  'questions asked together past the last one a channel takes are answered once on a new channel',
  CHANNEL_REQUESTS_OPTIONS,
  () => answersPastTheRequestLimit('the buyer', false),
);
