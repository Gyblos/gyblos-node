import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLI_E2E_EXCEPTION_KINDS,
  cliCommandPaths,
  cliE2eCoverageIssues,
  cliE2eFiles,
} from './cli-e2e-coverage';
import { CLI_E2E_COVERAGE } from './cli-e2e-coverage-manifest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function main(): Promise<void> {
  const commands = cliCommandPaths();
  const issues = cliE2eCoverageIssues(
    commands,
    CLI_E2E_COVERAGE,
    await cliE2eFiles(ROOT),
  );
  if (issues.length > 0) {
    for (const issue of issues) console.error(issue);
    process.exitCode = 1;
    return;
  }
  const covered = commands.filter((command) =>
    Object.hasOwn(CLI_E2E_COVERAGE.tests, command),
  );
  const pending = commands.filter(
    (command) =>
      CLI_E2E_COVERAGE.exceptions[command]?.kind ===
      CLI_E2E_EXCEPTION_KINDS.PENDING,
  );
  const outOfHarness = commands.length - covered.length - pending.length;
  console.log(
    `CLI E2E coverage: ${commands.length} commands; ${covered.length} covered by a CLI E2E test; ${pending.length} pending with a reason; ${outOfHarness} out of harness with a reason; OK.`,
  );
  if (pending.length > 0) {
    console.log('Pending CLI E2E tests:');
    for (const command of pending) console.log(`  ${command}`);
  }
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'CLI E2E coverage check failed.',
  );
  process.exitCode = 1;
});
