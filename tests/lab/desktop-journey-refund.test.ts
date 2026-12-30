import { test } from 'node:test';

import { JOURNEY_TIMES } from '../support/desktop-journey-constants';
import { JOURNEY_MODELS } from '../support/desktop-journey-network';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';
import { refundedJourney } from '../support/desktop-journey-wallet';

const { FIRST, SECOND } = JOURNEY_MODELS;

void test(
  'the real app never counts a refunded deposit as held',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: [FIRST, SECOND], usdc: 988_226n, auto: true, expires: true },
      refundedJourney,
    ),
);
