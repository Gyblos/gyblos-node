import { test } from 'node:test';

import { CLI_E2E_PRICES } from '../support/cli-e2e-host';
import {
  JOURNEY_DEPOSIT,
  JOURNEY_TIMES,
} from '../support/desktop-journey-constants';
import { JOURNEY_MODELS } from '../support/desktop-journey-network';
import {
  founderJourney,
  oneDepositJourney,
  stoppedAnswerJourney,
} from '../support/desktop-journey-steps';
import { unintendedSpendJourney } from '../support/desktop-journey-unintended';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

const skip = JOURNEY_SKIP;

void test(
  'the real app shows the money the chain holds at every step of the founder journey',
  { skip, timeout: JOURNEY_TIMES.caseMs },
  (context) => walk(context, {}, founderJourney),
);

void test(
  'the real app counts one deposit once when it moves from one seller to another',
  { skip, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(
      context,
      {
        models: [JOURNEY_MODELS.FIRST, JOURNEY_MODELS.SECOND],
        usdc: JOURNEY_DEPOSIT,
        prices: new Map([[JOURNEY_MODELS.SECOND, CLI_E2E_PRICES.HIGH]]),
      },
      oneDepositJourney,
    ),
);

void test(
  'the real app answers the next question to a seller after an answer was stopped halfway',
  { skip, timeout: JOURNEY_TIMES.caseMs },
  (context) =>
    walk(context, { models: [JOURNEY_MODELS.SECOND] }, stoppedAnswerJourney),
);

void test(
  'the real app never sends a draft or picks a paid offer by itself',
  { skip, timeout: JOURNEY_TIMES.caseMs },
  (context) => {
    const alsoFree = [JOURNEY_MODELS.FIRST, JOURNEY_MODELS.SECOND];
    const models = [JOURNEY_MODELS.WAITED, ...alsoFree];
    return walk(context, { models, alsoFree }, unintendedSpendJourney);
  },
);
