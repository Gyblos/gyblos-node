import { test } from 'node:test';

import { JOURNEY_TIMES } from '../support/desktop-journey-constants';
import { JOURNEY_MODELS } from '../support/desktop-journey-network';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';
import { anotherComputerJourney } from '../support/desktop-journey-wallet';

const { FIRST, SECOND } = JOURNEY_MODELS;

void test(
  'the real app counts the deposit of another computer once while it opens its own',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: [FIRST, SECOND], usdc: 999_702n, auto: true },
      anotherComputerJourney,
    ),
);
