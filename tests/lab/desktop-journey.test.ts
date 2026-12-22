import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { journeyElectronInstalled } from '../support/desktop-journey-app';
import { journeyNetwork } from '../support/desktop-journey-network';
import { journeyReport } from '../support/desktop-journey-report';
import { founderJourney } from '../support/desktop-journey-steps';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

const CASE_MS = 900_000;
const skip =
  process.env.GYBLOS_DESKTOP_JOURNEY !== '1'
    ? 'Run by hand with pnpm desktop:journey.'
    : !journeyElectronInstalled()
      ? 'Electron is not installed.'
      : NATIVE_CAPABILITY.transportSkip;

void test(
  'the real app shows the money the chain holds at every step of the founder journey',
  { skip, timeout: CASE_MS },
  async (context) => {
    const directory = await mkdtemp(join(tmpdir(), 'gyblos-desktop-journey-'));
    context.diagnostic(`Screens and report: ${directory}`);
    const network = await journeyNetwork(directory);
    try {
      const report = journeyReport(directory, network);
      const app = await founderJourney(network, report);
      const { windows, unexpected } = await app.state();
      await report.write();
      assert.ok(windows.every(({ visible, focused }) => !visible && !focused));
      assert.deepEqual(unexpected, []);
      assert.equal(await app.blocked(), '');
      assert.deepEqual(network.host.chain.errors(), []);
      assert.deepEqual(report.differences, []);
    } finally {
      await network.close();
    }
  },
);
