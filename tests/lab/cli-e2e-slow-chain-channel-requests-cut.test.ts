import { test } from 'node:test';

import {
  answersAfterAStopWhileClosing,
  CHANNEL_REQUESTS_OPTIONS,
} from '../support/cli-e2e-channel-requests';

for (const stopped of ['the seller', 'the buyer'] as const)
  void test(
    `an API key is answered on a new channel after ${stopped} stopped while a full one was closing`,
    CHANNEL_REQUESTS_OPTIONS,
    () => answersAfterAStopWhileClosing(stopped),
  );
