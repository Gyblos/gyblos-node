import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CLI_E2E_EXCEPTION_KINDS,
  cliCommandPaths,
  cliE2eCoverageIssues,
  cliE2eFiles,
} from './cli-e2e-coverage';
import {
  CLI_ARGUMENT_TABLES,
  CLI_COMMAND_OWNERS,
  CLI_COMMAND_TABLE_EXEMPTIONS,
  CLI_E2E_COVERAGE,
  CLI_WORD_OWNERS,
  cliWords,
  commandWordsOf,
} from './cli-e2e-coverage-manifest';
import { CLI_LITERAL_SITES } from './cli-literal-sites';
import {
  argumentTableIssues,
  cliOwnerSources,
  cliSourceFiles,
  literalWordIssues,
  undeclaredCommandTableIssues,
  wordOwnerIssues,
} from './cli-literal-words';
import { cliProgram } from './cli-symbols';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function main(): Promise<void> {
  const commands = cliCommandPaths();
  const commandWords = commandWordsOf(commands);
  const sources = await cliSourceFiles(ROOT);
  const program = cliProgram(sources);
  const issues = [
    ...cliE2eCoverageIssues(
      commands,
      CLI_E2E_COVERAGE,
      await cliE2eFiles(ROOT),
    ),
    ...argumentTableIssues(CLI_ARGUMENT_TABLES, commandWords),
    ...wordOwnerIssues(
      CLI_WORD_OWNERS,
      await cliOwnerSources(ROOT, CLI_WORD_OWNERS),
    ),
    ...literalWordIssues(
      sources,
      cliWords(CLI_ARGUMENT_TABLES, commands),
      CLI_WORD_OWNERS,
      CLI_LITERAL_SITES,
      program,
    ),
    ...undeclaredCommandTableIssues(
      sources,
      CLI_COMMAND_OWNERS,
      CLI_COMMAND_TABLE_EXEMPTIONS,
      program,
    ),
  ];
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
  console.log(
    `CLI dispatch: ${sources.size} source files hold no command word or argument literal outside its owner table or a reviewed site (${CLI_LITERAL_SITES.length} reviewed sites, ${CLI_WORD_OWNERS.length} owner tables); OK.`,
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
