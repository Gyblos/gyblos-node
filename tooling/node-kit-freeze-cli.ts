import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BASELINE_PATH,
  freezeIssues,
  nodeSourceModules,
} from './node-kit-freeze';

const ROOT = process.env.GYBLOS_NODE_KIT_ROOT
  ? resolve(process.env.GYBLOS_NODE_KIT_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');

async function main(): Promise<void> {
  const parsed: unknown = JSON.parse(
    await readFile(join(ROOT, BASELINE_PATH), 'utf8'),
  );
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !Array.isArray((parsed as { roleModules?: unknown }).roleModules)
  )
    throw new Error(`${BASELINE_PATH}: roleModules must be an array.`);
  const baseline = (parsed as { roleModules: unknown[] }).roleModules.filter(
    (entry): entry is string => typeof entry === 'string',
  );
  const current = await nodeSourceModules(ROOT);
  const issues = freezeIssues(current, baseline);
  if (issues.length > 0) {
    for (const issue of issues) console.error(issue);
    process.exitCode = 1;
    return;
  }
  console.log(`Node kit freeze: ${current.length} role modules recorded; OK.`);
}

void main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'Node kit freeze check failed.',
  );
  process.exitCode = 1;
});
