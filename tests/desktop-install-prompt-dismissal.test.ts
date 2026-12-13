import assert from 'node:assert/strict';
import { test } from 'node:test';

import { INSTALL_LOCATION } from '@gyblos/desktop/constants';
import {
  installPromptSession,
  type InstallLocationDeps,
} from '@gyblos/desktop/install-location';

const { ACTION: INSTALL_ACTION } = INSTALL_LOCATION;

const deps: InstallLocationDeps = {
  bundlePath: () => '/Volumes/Gyblos/Gyblos.app',
  applicationsCopy: async () => null,
  ownIdentity: async () => ({
    bundleId: 'org.gyblos.desktop',
    version: '0.1.0-beta.17',
  }),
  moveToApplications: () => true,
  openApplications: async () => true,
  report: () => undefined,
};

void test('a dismissed install prompt stays hidden for the rest of the app run, across renderer reloads', async () => {
  const run = installPromptSession(deps);
  assert.equal((await run.prompt())?.action, INSTALL_ACTION.MOVE);
  run.dismiss();
  assert.equal(await run.prompt(), null);
  assert.equal(await run.prompt(), null);
});

void test('a new app run offers the install prompt again after an earlier run was dismissed', async () => {
  installPromptSession(deps).dismiss();
  assert.equal(
    (await installPromptSession(deps).prompt())?.action,
    INSTALL_ACTION.MOVE,
  );
});
