import { test } from 'node:test';

import { apiKeyJourney } from '../support/desktop-journey-answers';
import { JOURNEY_TIMES } from '../support/desktop-journey-constants';
import { JOURNEY_MODELS } from '../support/desktop-journey-network';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

const { FIRST, SECOND } = JOURNEY_MODELS;

void test(
  'the real app, its API key and two sellers agree on what was charged',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: [FIRST, SECOND], usdc: 2_500_000n, auto: true },
      apiKeyJourney,
    ),
);
