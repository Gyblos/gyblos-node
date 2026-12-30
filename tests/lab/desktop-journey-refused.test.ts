import { test } from 'node:test';

import {
  JOURNEY_DEPOSIT,
  JOURNEY_TIMES,
} from '../support/desktop-journey-constants';
import { JOURNEY_MODELS } from '../support/desktop-journey-network';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';
import {
  emptyWalletJourney,
  goneSellerJourney,
} from '../support/desktop-journey-wallet';

const { FIRST } = JOURNEY_MODELS;

void test(
  'the real app says the wallet is short when it holds less than the smallest deposit',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: [FIRST], usdc: 5_000n, auto: true },
      emptyWalletJourney,
    ),
);

void test(
  'the real app says the seller is gone when it stopped',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: [FIRST], usdc: JOURNEY_DEPOSIT, auto: true },
      goneSellerJourney,
    ),
);
