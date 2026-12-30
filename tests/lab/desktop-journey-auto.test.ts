import { test } from 'node:test';

import {
  JOURNEY_DEPOSIT,
  JOURNEY_TIMES,
} from '../support/desktop-journey-constants';
import {
  autoTwiceJourney,
  JOURNEY_SWITCH_MODELS,
  longBusyJourney,
  refusedReadsJourney,
  shortlyBusyJourney,
} from '../support/desktop-journey-switch';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

void test(
  'the real app answers two Auto questions with one deposit',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      {
        models: JOURNEY_SWITCH_MODELS.slice(0, 1),
        usdc: JOURNEY_DEPOSIT,
        auto: true,
      },
      autoTwiceJourney,
    ),
);

void test(
  'the real app moves its only deposit while the RPC refuses some reads',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: JOURNEY_SWITCH_MODELS.slice(0, 2), usdc: 988_183n, auto: true },
      refusedReadsJourney,
    ),
);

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
