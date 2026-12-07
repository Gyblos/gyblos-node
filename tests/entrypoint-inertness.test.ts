// Owns offline import-inertness regressions for product executable entrypoints and node lifecycle; lab
// entrypoints are checked in tests/lab. No funded wallets or live services.
import assert from 'node:assert/strict';
import test from 'node:test';

import { NODE_STATES } from '@gyblos/node/constants';
import { createNodeLifecycle } from '@gyblos/node/lifecycle';

import { assertImportsInert } from './support/inertness';
import { NATIVE_CAPABILITY } from './support/native-runtime';

void test('the executable seller compatibility shim is not a public import', () => {
  assert.throws(() => import.meta.resolve('@gyblos/node-app/main'), {
    code: 'ERR_PACKAGE_PATH_NOT_EXPORTED',
  });
});

void test('all executable modules are inert when imported', async (context) => {
  let starts = 0;
  let stops = 0;
  const node = createNodeLifecycle(async () => {
    starts++;
    return {
      async close() {
        stops++;
      },
    };
  });
  assert.equal(node.health().state, NODE_STATES.STOPPED);
  await Promise.all([node.start(), node.start()]);
  assert.equal(starts, 1);
  assert.equal(node.health().state, NODE_STATES.RUNNING);
  await node.stop();
  await node.stop();
  assert.equal(stops, 1);
  assert.equal(node.health().state, NODE_STATES.STOPPED);
  const failure = new Error('Synthetic startup refusal');
  const refused = createNodeLifecycle(async () => {
    throw failure;
  });
  await assert.rejects(refused.start(), (error) => error === failure);
  assert.equal(refused.health().state, NODE_STATES.STOPPED);
  let releaseStart = () => {};
  let releaseStop = () => {};
  let reportClosing = () => {};
  const closing = new Promise<void>((resolve) => {
    reportClosing = resolve;
  });
  let racingStarts = 0;
  let racingStops = 0;
  const racing = createNodeLifecycle(async () => {
    racingStarts++;
    if (racingStarts === 1)
      await new Promise<void>((resolve) => {
        releaseStart = resolve;
      });
    return {
      async close() {
        racingStops++;
        if (racingStops === 1) {
          reportClosing();
          await new Promise<void>((resolve) => {
            releaseStop = resolve;
          });
        }
      },
    };
  });
  const firstStart = racing.start();
  const stopping = racing.stop();
  const restarting = racing.start();
  await Promise.resolve();
  releaseStart();
  await firstStart;
  await closing;
  const duringShutdown = racing.start();
  assert.equal(racingStarts, 1);
  releaseStop();
  await Promise.all([stopping, restarting, duringShutdown]);
  assert.equal(racingStarts, 2);
  assert.equal(racingStops, 1);
  assert.equal(racing.health().state, NODE_STATES.RUNNING);
  await racing.stop();
  assert.equal(racingStops, 2);
  assert.equal(racing.health().state, NODE_STATES.STOPPED);
  await assertImportsInert(async () => {
    await import('@gyblos/telemetry-file');
    await import('@gyblos/node/telemetry-startup');
    await import('@gyblos/telemetry-console');
    await import('@gyblos/telemetry-otel');
    await import('@gyblos/node-app/buyer-setup');
    await import('@gyblos/node-app/buyer-init');
    await import('@gyblos/node-app/buyer-entry');
    await import('@gyblos/node-app/buyer-portal-cli');
    await import('@gyblos/buyer/portal-startup');
    await import('@gyblos/buyer/portal-status');
    await import('@gyblos/buyer/portal-tunnel-sidecar');
    await import('@gyblos/desktop/remote-access-model');
    await import('@gyblos/desktop/remote-access-handlers');
    await import('@gyblos/desktop/remote-access-storage');
    await import('@gyblos/desktop/tunnel-managed');
    await import('@gyblos/desktop/portal-managed');
    await import('@gyblos/node-app/cli');
    await import('@gyblos/desktop/wallet-restore');
    await import('@gyblos/discovery-index/worker');
    await import('@gyblos/metrics-collector/worker');
    await import('@gyblos/node/receipt-uploader');
    await import('@gyblos/node/receipt-uploader-startup');
    await import('@gyblos/node/observation-buffer');
    await import('@gyblos/protocol/observation-upload');
    await import('@gyblos/buyer/control');
    await import('@gyblos/node/control');
    await import('@gyblos/receipt-collector/main');
    await import('@gyblos/model-verifier/main');
    await import('@gyblos/node/receipts');
    await import('@gyblos/node/buyer-paid-error');
    await import('@gyblos/node/control-readiness');
    await import('@gyblos/transport-iroh/control-client');
    await import('@gyblos/transport-iroh/control-server');
    await context.test(
      'native role setup entry is inert when imported',
      { skip: NATIVE_CAPABILITY.bindingSkip },
      async () => {
        await import('@gyblos/node-app/daemon');
        await import('@gyblos/node-app/setup');
        await import('@gyblos/node-app/buyer-free-main');
        await import('@gyblos/node-app/buyer-chat-cli');
        await import('@gyblos/node-app/buyer-sellers-cli');
        await import('@gyblos/buyer/chat-cli-turn');
        await import('@gyblos/buyer/free-startup');
        await import('@gyblos/inference');
        await import('@gyblos/inference/conversation');
        await import('@gyblos/inference/observation');
        await import('@gyblos/transport-iroh/free-client');
      },
    );
  });
});
