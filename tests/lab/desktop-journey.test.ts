import { test } from 'node:test';

import { JOURNEY_TIMES } from '../support/desktop-journey-constants';
import { founderJourney } from '../support/desktop-journey-steps';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

const skip = JOURNEY_SKIP;

void test(
  'the real app shows the money the chain holds at every step of the founder journey',
  { skip, timeout: JOURNEY_TIMES.caseMs },
  (context) => walk(context, {}, founderJourney),
);
