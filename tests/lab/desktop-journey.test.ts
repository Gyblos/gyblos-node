import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { CLI_E2E_PRICES } from '../support/cli-e2e-host';
import { journeyElectronInstalled } from '../support/desktop-journey-app';
import { JOURNEY_DEPOSIT } from '../support/desktop-journey-constants';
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

const CASE_MS = 900_000;
const skip =
  process.env.GYBLOS_DESKTOP_JOURNEY !== '1'
    ? 'Run by hand with pnpm desktop:journey.'
    : !journeyElectronInstalled()
      ? 'Electron is not installed.'
      : NATIVE_CAPABILITY.transportSkip;

async function walk(
  context: TestContext,
  options: JourneyNetworkOptions,
  journey: typeof founderJourney,
) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-desktop-journey-'));
  context.diagnostic(`Screens and report: ${directory}`);
  const network = await journeyNetwork(directory, options);
  try {
    const report = journeyReport(directory, network);
    const app = await journey(network, report);
    await report.write();
    const { windows, unexpected } = await app.state();
    assert.ok(windows.every(({ visible, focused }) => !visible && !focused));
    assert.deepEqual(unexpected, []);
    assert.equal(await app.blocked(), '');
    assert.deepEqual(network.host.chain.errors(), []);
    assert.deepEqual(report.differences, []);
  } finally {
    await network.close();
  }
}

void test(
  'the real app shows the money the chain holds at every step of the founder journey',
  { skip, timeout: CASE_MS },
  (context) => walk(context, {}, founderJourney),
);

void test(
  'the real app counts one deposit once when it moves from one seller to another',
  { skip, timeout: CASE_MS },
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
  { skip, timeout: CASE_MS },
  (context) =>
    walk(context, { models: [JOURNEY_MODELS.SECOND] }, stoppedAnswerJourney),
);

void test(
  'the real app never sends a draft or picks a paid offer by itself',
  { skip, timeout: CASE_MS },
  (context) => {
    const alsoFree = [JOURNEY_MODELS.FIRST, JOURNEY_MODELS.SECOND];
    const models = [JOURNEY_MODELS.WAITED, ...alsoFree];
    return walk(context, { models, alsoFree }, unintendedSpendJourney);
  },
);
