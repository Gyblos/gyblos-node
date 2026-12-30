import { test } from 'node:test';

import { JOURNEY_TIMES } from '../support/desktop-journey-constants';
import { JOURNEY_MODELS } from '../support/desktop-journey-network';
import { unintendedSpendJourney } from '../support/desktop-journey-unintended';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

const skip = JOURNEY_SKIP;

void test(
  'the real app never sends a draft or picks a paid offer by itself',
  { skip, timeout: JOURNEY_TIMES.caseMs },
  (context) => {
    const alsoFree = [JOURNEY_MODELS.FIRST, JOURNEY_MODELS.SECOND];
    const models = [JOURNEY_MODELS.WAITED, ...alsoFree];
    return walk(context, { models, alsoFree }, unintendedSpendJourney);
  },
);
