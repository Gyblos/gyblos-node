import { test } from 'node:test';

import { JOURNEY_TIMES } from '../support/desktop-journey-constants';
import {
  JOURNEY_SWITCH_MODELS,
  longBusyJourney,
  shortlyBusyJourney,
} from '../support/desktop-journey-switch';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

void test(
  'the real app moves its only deposit once the first seller ends an answer to another buyer',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: JOURNEY_SWITCH_MODELS.slice(0, 2), usdc: 988_183n, auto: true },
      shortlyBusyJourney,
    ),
);

void test(
  'the real app sends nothing while the seller that holds its only deposit stays busy',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: JOURNEY_SWITCH_MODELS.slice(0, 2), usdc: 988_183n, auto: true },
      longBusyJourney,
    ),
);
