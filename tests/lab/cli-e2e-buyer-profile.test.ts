import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';

void test(
  'buyer profile commands refuse unattended login and missing profiles offline',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment(workspace.environment),
      };
      const login = await cliE2eRun(['buyer', 'login', '--json'], options);
      assert.equal(login.code, 1);
      assert.match(login.stdout, /CLI_USAGE/);
      const status = await cliE2eRun(['buyer', 'whoami'], options);
      assert.equal(status.code, 1);
      assert.match(status.stderr, /buyer init/);
      const logout = await cliE2eRun(['buyer', 'logout', '--all'], options);
      assert.equal(logout.code, 1);
      assert.match(logout.stderr, /buyer init/);
    } finally {
      await workspace.close();
    }
  },
);
