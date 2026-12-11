import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { moduleGraph } from './boundaries/analyze';
import { sourceFiles } from './boundaries/inventory';
import {
  assertingSources,
  isProductSource,
  missingEntrypoints,
  PRODUCT_ENTRYPOINTS,
  REACHABILITY_ROOTS,
  rootOf,
  scriptEntrypoints,
  unreachableModules,
} from './boundaries/reachability';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ARGUMENTS = process.argv.slice(2);
const SOURCE = /\.(?:ts|tsx)$/;
const AMBIENT = /\.d\.ts$/;

function repositoryPath(source: string): string {
  return source.startsWith(`${ROOT}/`) ? source.slice(ROOT.length + 1) : source;
}

function byteSize(source: string): number {
  return statSync(resolve(ROOT, source)).size;
}

function manifestScripts(path: string): Record<string, string> {
  const value: unknown = JSON.parse(readFileSync(resolve(ROOT, path), 'utf8'));
  if (typeof value !== 'object' || value === null)
    throw new Error(`Invalid manifest: ${path}`);
  const scripts = (value as { scripts?: unknown }).scripts;
  if (scripts === undefined) return {};
  if (typeof scripts !== 'object' || scripts === null)
    throw new Error(`Invalid manifest scripts: ${path}`);
  const result: Record<string, string> = {};
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== 'string')
      throw new Error(`Invalid manifest script: ${path}`);
    result[name] = command;
  }
  return result;
}

function declaredEntrypoints(): string[] {
  const apps = readdirSync(resolve(ROOT, 'apps'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return [
    ...PRODUCT_ENTRYPOINTS,
    ...scriptEntrypoints(manifestScripts('package.json'), ''),
    ...apps.flatMap((app) =>
      scriptEntrypoints(
        manifestScripts(`apps/${app}/package.json`),
        `apps/${app}`,
      ),
    ),
  ];
}

async function main() {
  if (ARGUMENTS.some((argument) => argument !== '--json'))
    throw new Error('Supported options: --json.');
  process.chdir(ROOT);
  const graph = await moduleGraph(await sourceFiles(ROOT), ROOT);
  const modules = graph.modules
    .filter(
      (module) =>
        !module.source.includes('node_modules/') &&
        SOURCE.test(module.source) &&
        !AMBIENT.test(module.source),
    )
    .map((module) => ({
      source: repositoryPath(module.source),
      dependencies: module.dependencies
        .filter((dependency) => !dependency.couldNotResolve)
        .map((dependency) => repositoryPath(dependency.resolved)),
    }));
  const product = modules.filter(
    (module) => rootOf(module.source) === REACHABILITY_ROOTS.PRODUCT,
  ).length;
  const entrypoints = declaredEntrypoints();
  const missing = missingEntrypoints(modules, entrypoints);
  if (missing.length > 0)
    throw new Error(
      `Declared product entrypoint is missing from the module graph: ${missing.join(', ')}.`,
    );
  const unreachable = unreachableModules(modules, entrypoints)
    .map((module) => ({
      ...module,
      bytes: byteSize(module.source),
      tests: assertingSources(modules, module.source, REACHABILITY_ROOTS.TESTS),
    }))
    .sort(
      (left, right) =>
        right.bytes - left.bytes ||
        left.source.localeCompare(right.source, 'en'),
    );
  if (ARGUMENTS.includes('--json')) {
    console.log(JSON.stringify({ product, unreachable }, null, 2));
    return;
  }
  const orphans = unreachable.filter((module) => module.roots.length === 0);
  console.log(
    `Reachability report: ${product} product modules; ${unreachable.length} unreachable from product entrypoints (${orphans.length} with no importer at all).`,
  );
  for (const module of unreachable)
    console.log(
      `${module.bytes}\t${module.source}\t${module.roots.length === 0 ? 'no root' : module.roots.join(',')}\ttests=${module.tests.length}`,
    );
}

main().catch(() => {
  console.error(
    'Reachability analysis failed. Check dependency installation, source resolution and configuration.',
  );
  process.exitCode = 1;
});
