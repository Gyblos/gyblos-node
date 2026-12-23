import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';

const NO_BUYER =
  'No buyer settings found in this home. Run `gyblos buyer init` first. It keeps a wallet and payment records that are already here.';

type Run = (args: readonly string[]) => ReturnType<typeof cliE2eRun>;

async function inEmptyHome(check: (run: Run) => Promise<void>) {
  const workspace = await createAcceptanceWorkspace();
  try {
    await check((args) =>
      cliE2eRun(args, {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          HOME: workspace.root,
          GYBLOS_HOME: join(workspace.root, 'missing'),
          [CLI_E2E_ENV.terminal]: '1',
          [CLI_E2E_ENV.stderrTerminal]: '1',
        }),
      }),
    );
  } finally {
    await workspace.close();
  }
}

async function refusesText(run: Run, args: readonly string[]) {
  const text = await run(args);
  assert.deepEqual(
    [args, text.code, text.stdout, text.stderr.trimEnd()],
    [args, 1, '', NO_BUYER],
  );
}

async function refusesBoth(run: Run, args: readonly string[]) {
  await refusesText(run, args);
  const json = await run([...args, '--json']);
  const document = JSON.parse(json.stdout) as Record<string, unknown>;
  assert.deepEqual(
    [
      args,
      json.code,
      json.stderr,
      document.ok,
      document.code,
      document.message,
    ],
    [args, 1, '', false, 'CLI_CONFIG_MISSING', NO_BUYER],
  );
}

void test(
  'buyer start, free, account and doctor commands answer an empty home with the same sentence and exit code',
  { timeout: CLI_E2E.caseMs },
  () =>
    inEmptyHome(async (run) => {
      for (const args of [
        ['buyer', 'start'],
        ['buyer', 'free'],
        ['buyer', 'login'],
      ])
        await refusesText(run, args);
      for (const args of [
        ['buyer', 'whoami'],
        ['buyer', 'logout'],
      ])
        await refusesBoth(run, args);
      const doctor = await run(['buyer', 'doctor']);
      assert.deepEqual([doctor.code, doctor.stderr], [1, '']);
      assert.equal(
        doctor.stdout.split('\n')[1],
        `  FAIL  home       ${NO_BUYER}`,
      );
    }),
);

void test(
  'buyer balance, seller, chat and channel commands answer an empty home with the same sentence and exit code',
  { timeout: CLI_E2E.caseMs },
  () =>
    inEmptyHome(async (run) => {
      for (const args of [
        ['buyer', 'balance'],
        ['buyer', 'sellers'],
        ['buyer', 'chat'],
        ['buyer', 'channels'],
        ['buyer', 'channels', 'close', 'ab'],
        ['buyer', 'withdraw'],
      ])
        await refusesBoth(run, args);
    }),
);

void test(
  'buyer settings and agent answer an empty home with the same sentence and exit code',
  { timeout: CLI_E2E.caseMs },
  () =>
    inEmptyHome(async (run) => {
      for (const args of [
        ['buyer', 'max', '0.1'],
        ['buyer', 'auto', 'off'],
        ['buyer', 'when-exhausted', 'ask'],
        ['buyer', 'max-channels', '2'],
        ['buyer', 'code', 'off'],
        ['buyer', 'agent', 'codex'],
      ])
        await refusesBoth(run, args);
    }),
);
