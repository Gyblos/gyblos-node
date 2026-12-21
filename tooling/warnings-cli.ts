import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';

import {
  readWarningBudget,
  totalWarnings,
  warningProblems,
  writeWarningBudget,
  type WarningTotal,
} from './warnings';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const BUDGET_PATH = resolve(ROOT, 'tooling/lint-warning-budget.json');

async function liveWarnings(): Promise<WarningTotal> {
  const eslint = new ESLint({ cwd: ROOT });
  const results = await eslint.lintFiles(['.']);
  const totals = totalWarnings(results);
  if (totals.errors > 0) {
    const formatter = await eslint.loadFormatter('stylish');
    console.error(await formatter.format(ESLint.getErrorResults(results)));
  }
  return totals;
}

async function run(): Promise<void> {
  const command = process.argv[2] ?? 'check';
  if (command !== 'check' && command !== 'report')
    throw new Error('Usage: warnings-cli.ts check | report [--write]');
  const totals = await liveWarnings();
  const budget = await readWarningBudget(BUDGET_PATH);
  if (command === 'report') {
    if (process.argv.includes('--write')) {
      await writeWarningBudget(BUDGET_PATH, totals.warnings);
      console.log(`Lint warning budget: ${budget} -> ${totals.warnings}.`);
      return;
    }
    console.log(`Lint warnings: ${totals.warnings}; budget ${budget}.`);
    return;
  }
  if (totals.errors > 0) {
    console.error(`${totals.errors} lint errors.`);
    process.exitCode = 1;
    return;
  }
  const problems = warningProblems(totals.warnings, budget);
  if (problems.length > 0) {
    for (const problem of problems) console.error(problem);
    process.exitCode = 1;
    return;
  }
  const hint =
    totals.warnings < budget
      ? ' Lower it with pnpm warnings:report --write.'
      : '';
  console.log(
    `Lint warning ratchet: ${totals.warnings} warnings, budget ${budget}.${hint}`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  void run().catch((error: unknown) => {
    console.error(
      error instanceof Error ? error.message : 'Lint warning check failed.',
    );
    process.exitCode = 1;
  });
