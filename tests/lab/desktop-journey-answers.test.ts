import { test } from 'node:test';

import {
  killedOpeningJourney,
  openingWrittenJourney,
  stoppedFreeJourney,
} from '../support/desktop-journey-answers';
import {
  JOURNEY_DEPOSIT,
  JOURNEY_TIMES,
} from '../support/desktop-journey-constants';
import { JOURNEY_MODELS } from '../support/desktop-journey-network';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

const { FIRST } = JOURNEY_MODELS;

void test(
  'the real app charges nothing for a free answer stopped halfway',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: [FIRST], usdc: JOURNEY_DEPOSIT },
      stoppedFreeJourney,
    ),
);

void test(
  'the real app makes one deposit when it is killed during an opening',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: [FIRST], usdc: JOURNEY_DEPOSIT },
      killedOpeningJourney,
    ),
);

void test(
  'the real app answers a question sent while it writes the opening of that channel',
  { skip: JOURNEY_SKIP, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      { models: [FIRST], usdc: JOURNEY_DEPOSIT },
      openingWrittenJourney,
    ),
);
