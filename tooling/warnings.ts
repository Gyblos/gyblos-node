import { lstatSync } from 'node:fs';
import { readFile, realpath, writeFile } from 'node:fs/promises';

export type WarningTotal = { warnings: number; errors: number };

const BUDGET_KEY = 'warnings';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function totalWarnings(
  results: readonly { warningCount: number; errorCount: number }[],
): WarningTotal {
  let warnings = 0;
  let errors = 0;
  for (const result of results) {
    warnings += result.warningCount;
    errors += result.errorCount;
  }
  return { warnings, errors };
}

export function parseWarningBudget(text: string): number {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Lint warning budget is not JSON.');
  }
  const budget = isRecord(parsed) ? parsed[BUDGET_KEY] : undefined;
  if (typeof budget !== 'number' || !Number.isSafeInteger(budget) || budget < 0)
    throw new Error(
      'Lint warning budget needs a non-negative integer "' + BUDGET_KEY + '".',
    );
  return budget;
}

export function renderWarningBudget(warnings: number): string {
  return JSON.stringify({ [BUDGET_KEY]: warnings }, null, 2) + '\n';
}

export function warningProblems(warnings: number, budget: number): string[] {
  if (warnings <= budget) return [];
  return [`${warnings} lint warnings exceed the budget of ${budget}.`];
}

async function ownedBudgetFile(path: string): Promise<void> {
  if ((await realpath(path)) !== path || !lstatSync(path).isFile())
    throw new Error('Invalid lint warning budget file.');
}

export async function readWarningBudget(path: string): Promise<number> {
  await ownedBudgetFile(path);
  return parseWarningBudget(await readFile(path, 'utf8'));
}

export async function writeWarningBudget(
  path: string,
  warnings: number,
): Promise<void> {
  await ownedBudgetFile(path);
  await writeFile(path, renderWarningBudget(warnings));
}
