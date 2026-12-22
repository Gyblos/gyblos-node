import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { LEGACY_LOCAL_PATHS } from '@gyblos/config';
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

void test(
  'the help of chat, start, free and logs lists the options that change what the command does',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    try {
      const env = cliE2eEnvironment({ ...workspace.environment });
      const buyer = ['--seller', '--no-auto-channel', '--accept-price-change'];
      const paid = [...buyer, '--price-tolerance', '--auto-price-ceilings'];
      for (const [command, options] of [
        [
          ['buyer', 'chat'],
          [...paid, '--json', '--timing'],
        ],
        [
          ['buyer', 'start'],
          [...paid, '--prepare'],
        ],
        [['buyer', 'free'], buyer.slice(0, 2)],
        [
          ['logs'],
          [
            '--role',
            '--follow',
            '--json',
            '--level',
            '--component',
            '--operation',
            '--correlation-id',
            '--limit',
          ],
        ],
      ] as const) {
        const help = await cliE2eRun([...command, '--help'], {
          cwd: workspace.root,
          env,
        });
        assert.deepEqual([command, help.code, help.stderr], [command, 0, '']);
        assert.equal(help.stdout.includes('| --price-tolerance'), false);
        assert.deepEqual(
          options.filter((option) => !help.stdout.includes(option)),
          [],
          command.join(' '),
        );
        assert.equal(help.stdout.trim().split('\n').length, 1, help.stdout);
      }
    } finally {
      await workspace.close();
    }
  },
);

void test(
  'buyer setup without a network, or next to an old layout, says so in one line and exits 1',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    try {
      const failed = await cliE2eRun(['buyer', 'setup'], {
        cwd: workspace.root,
        env: cliE2eEnvironment({ ...workspace.environment }),
      });
      assert.deepEqual([failed.code, failed.stdout], [1, '']);
      assert.equal(
        failed.stderr.replace(`${CLI_E2E.externalBlocked}\n`, ''),
        'Could not prepare the buyer tokenizer. Check the network and the configured endpoint.\n',
      );

      await mkdir(join(workspace.root, LEGACY_LOCAL_PATHS.tokenizer), {
        recursive: true,
      });
      const old = await cliE2eRun(['buyer', 'setup'], {
        cwd: workspace.root,
        env: cliE2eEnvironment({ ...workspace.environment }),
      });
      assert.deepEqual(
        [old.code, old.stdout, old.stderr],
        [
          1,
          '',
          'Could not prepare the buyer tokenizer: move the old .local layout first (docs/running-a-node.md)\n',
        ],
      );
    } finally {
      await workspace.close();
    }
  },
);
