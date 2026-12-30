import { test } from 'node:test';

import {
  JOURNEY_STRATEGIES,
  JOURNEY_TIMES,
} from '../support/desktop-journey-constants';
import {
  JOURNEY_SWITCH_MODELS,
  switchJourney,
} from '../support/desktop-journey-switch';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

void test(
  'the real app answers three sellers chosen in turn with a wallet that holds only one deposit',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: JOURNEY_SWITCH_MODELS, usdc: 988_183n },
      switchJourney(JOURNEY_STRATEGIES.CHEAPEST, JOURNEY_SWITCH_MODELS),
    ),
);
