import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';

void test(
  'buyer setup answers --help, refuses options before any download, and setup refuses an unknown option with its usage',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    try {
      const env = cliE2eEnvironment({ ...workspace.environment });
      const help = await cliE2eRun(['buyer', 'setup', '--help'], {
        cwd: workspace.root,
        env,
      });
      assert.equal(help.code, 0, help.stderr);
      assert.equal(help.stderr, '');
      assert.match(help.stdout, /^Usage: gyblos buyer setup /m);

      const refused = await cliE2eRun(['buyer', 'setup', '--bogus'], {
        cwd: workspace.root,
        env,
      });
      assert.equal(refused.code, 1);
      assert.match(refused.stderr, /^Usage: gyblos buyer setup /m);

      const setup = await cliE2eRun(['setup', '--bogus'], {
        cwd: workspace.root,
        env,
      });
      assert.equal(setup.code, 1);
      assert.match(
        setup.stderr,
        /^Usage: gyblos setup --role buyer\|seller --mint <mint>$/m,
      );
      assert.doesNotMatch(setup.stderr, /node:internal/);
    } finally {
      await workspace.close();
    }
  },
);

void test(
  'an unknown buyer or seller command with --json writes the same usage failure document',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    try {
      const env = cliE2eEnvironment({ ...workspace.environment });
      const results = [];
      for (const role of ['buyer', 'seller']) {
        const result = await cliE2eRun([role, 'bogus', '--json'], {
          cwd: workspace.root,
          env,
        });
        assert.equal(result.code, 1, role);
        assert.equal(result.stderr, '', role);
        const document = JSON.parse(result.stdout) as {
          ok: boolean;
          code: string;
          message: string;
          remediation: string;
          detail: { usage: string };
        };
        assert.match(document.detail.usage, /^Usage: gyblos /);
        results.push({
          ok: document.ok,
          code: document.code,
          message: document.message,
          remediation: document.remediation,
        });
      }
      assert.deepEqual(results[0], results[1]);
      assert.equal(results[0]?.code, 'CLI_USAGE');
    } finally {
      await workspace.close();
    }
  },
);
