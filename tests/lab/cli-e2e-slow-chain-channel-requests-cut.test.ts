import { test } from 'node:test';

import {
  answersAfterTheSellerStopsWhileClosing,
  CHANNEL_REQUESTS_OPTIONS,
} from '../support/cli-e2e-channel-requests';

void test(
  'an API key is answered on a new channel after its seller stopped while it was closing a full one',
  CHANNEL_REQUESTS_OPTIONS,
  answersAfterTheSellerStopsWhileClosing,
);
