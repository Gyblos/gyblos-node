import { test } from 'node:test';

import { CLI_E2E_PRICES } from '../support/cli-e2e-host';
import {
  JOURNEY_DEPOSIT,
  JOURNEY_TIMES,
} from '../support/desktop-journey-constants';
import { JOURNEY_MODELS } from '../support/desktop-journey-network';
import {
  oneDepositJourney,
  stoppedAnswerJourney,
} from '../support/desktop-journey-steps';
import { JOURNEY_SKIP, walk } from '../support/desktop-journey-walk';

const skip = JOURNEY_SKIP;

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
