import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export const NODE_SOURCE = 'packages/node/src/';
export const BASELINE_PATH = 'tooling/node-kit-baseline.json';
const ROLE_MODULE = /^(?:buyer|seller|catalog)(?:-[^/]*)?\.ts$/;
const NON_MODULE = /(?:\.test|\.d)\.ts$/;

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function roleModules(paths: readonly string[]): string[] {
  return paths
    .filter((path) => {
      if (!path.startsWith(NODE_SOURCE)) return false;
      const name = basename(path);
      return ROLE_MODULE.test(name) && !NON_MODULE.test(name);
    })
    .sort();
}

export async function nodeSourceModules(root: string): Promise<string[]> {
  const entries = await readdir(join(root, 'packages', 'node', 'src'), {
    recursive: true,
  });
  return roleModules(
    entries
      .filter((entry) => entry.endsWith('.ts'))
      .map((entry) => `${NODE_SOURCE}${entry.replaceAll('\\', '/')}`),
  );
}

function roleOf(name: string): 'buyer' | 'seller' {
  return name.startsWith('seller') ? 'seller' : 'buyer';
}

function destinationOf(name: string): string {
  if (name.startsWith('catalog'))
    return 'the catalog projection stays here until step 6 or 7; the desktop app cannot import packages/buyer yet';
  return roleOf(name) === 'buyer'
    ? 'put buyer code in packages/buyer'
    : 'seller code moves to the seller package in step 6, so it does not belong here';
}

function frozenMessage(path: string): string {
  const destination = destinationOf(basename(path));
  return `${path}: packages/node is the shared node kit, frozen for role modules until step 6; ${destination}.`;
}

export function freezeIssues(
  current: readonly string[],
  baseline: readonly string[],
): string[] {
  const present = new Set(current);
  const recorded = new Set(baseline);
  const added = current.filter((path) => !recorded.has(path));
  const removed = baseline.filter((path) => !present.has(path));
  return [
    ...added.map(frozenMessage),
    ...removed.map(
      (path) =>
        `${path}: no longer exists; remove it from ${BASELINE_PATH} so the freeze ratchet shrinks.`,
    ),
  ];
}
