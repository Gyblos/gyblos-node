import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { CLI_E2E_PRICES } from '../support/cli-e2e-host';
import { journeyElectronInstalled } from '../support/desktop-journey-app';
import {
  JOURNEY_DEPOSIT,
  JOURNEY_TIMES,
} from '../support/desktop-journey-constants';
import {
  JOURNEY_MODELS,
  journeyNetwork,
  type JourneyNetworkOptions,
} from '../support/desktop-journey-network';
import { journeyReport } from '../support/desktop-journey-report';
import {
  founderJourney,
  oneDepositJourney,
  stoppedAnswerJourney,
} from '../support/desktop-journey-steps';
import { unintendedSpendJourney } from '../support/desktop-journey-unintended';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const skip =
  process.env.GYBLOS_DESKTOP_JOURNEY !== '1' &&
  'Run by hand with pnpm desktop:journey.';

async function walk(
  context: TestContext,
  options: JourneyNetworkOptions,
  journey: typeof founderJourney,
) {
  assert.ok(
    journeyElectronInstalled(),
    'Electron is not installed. Run node apps/desktop/node_modules/electron/install.js.',
  );
  assert.equal(NATIVE_CAPABILITY.transportSkip, false);
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-desktop-journey-'));
  context.diagnostic(`Screens and report: ${directory}`);
  const network = await journeyNetwork(directory, options);
  context.signal.addEventListener('abort', () => void network.close());
  try {
    const report = journeyReport(directory, network);
    try {
      const app = await journey(network, report);
      report.dialogs(await app.state());
    } finally {
      await report.write();
    }
    assert.equal(await network.blocked(), '');
    assert.deepEqual(network.host.chain.errors(), []);
    assert.deepEqual(report.differences, []);
  } finally {
    await network.close();
  }
}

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
