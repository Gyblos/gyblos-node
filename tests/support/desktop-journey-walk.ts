import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import {
  journeyElectronInstalled,
  type JourneyApp,
} from './desktop-journey-app';
import {
  journeyNetwork,
  type JourneyNetwork,
  type JourneyNetworkOptions,
} from './desktop-journey-network';
import { journeyReport, type JourneyReport } from './desktop-journey-report';
import { NATIVE_CAPABILITY } from './native-runtime';

export const JOURNEY_SKIP =
  process.env.GYBLOS_DESKTOP_JOURNEY !== '1' &&
  'Set GYBLOS_DESKTOP_JOURNEY=1, as pnpm desktop:journey does.';

export async function walk(
  context: TestContext,
  options: JourneyNetworkOptions,
  journey: (
    network: JourneyNetwork,
    report: JourneyReport,
  ) => Promise<JourneyApp>,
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
  if (process.env.GYBLOS_DESKTOP_JOURNEY_KEEP !== '1')
    await rm(directory, { recursive: true, force: true });
}
