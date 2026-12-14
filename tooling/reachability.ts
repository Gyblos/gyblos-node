import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { moduleGraph } from './boundaries/analyze';
import { sourceFiles } from './boundaries/inventory';
import {
  assertingSources,
  declaredEntrypoints,
  gateViolations,
  missingEntrypoints,
  REACHABILITY_ROOTS,
  rootOf,
  unreachableModules,
  type ManifestScripts,
} from './boundaries/reachability';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ARGUMENTS = process.argv.slice(2);
const SOURCE = /\.(?:ts|tsx)$/;
const AMBIENT = /\.d\.ts$/;
const GATE_OPTIONS = new Set(['--json', '--gate']);

function repositoryPath(source: string): string {
  return source.startsWith(`${ROOT}/`) ? source.slice(ROOT.length + 1) : source;
}

function byteSize(source: string): number {
  return statSync(resolve(ROOT, source)).size;
}

interface Manifest {
  readonly scripts: Record<string, string>;
  readonly dependencies: readonly string[];
}

function manifest(path: string): Manifest {
  const value: unknown = JSON.parse(readFileSync(resolve(ROOT, path), 'utf8'));
  if (typeof value !== 'object' || value === null)
    throw new Error(`Invalid manifest: ${path}`);
  const scripts = (value as { scripts?: unknown }).scripts;
  if (scripts === undefined) return { scripts: {}, dependencies: [] };
  if (typeof scripts !== 'object' || scripts === null)
    throw new Error(`Invalid manifest scripts: ${path}`);
  const result: Record<string, string> = {};
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== 'string')
      throw new Error(`Invalid manifest script: ${path}`);
    result[name] = command;
  }
  const dependencies = (value as { dependencies?: unknown }).dependencies;
  if (dependencies === undefined) return { scripts: result, dependencies: [] };
  if (typeof dependencies !== 'object' || dependencies === null)
    throw new Error(`Invalid manifest dependencies: ${path}`);
  return { scripts: result, dependencies: Object.keys(dependencies) };
}

function entrypointManifests(): ManifestScripts[] {
  const apps = readdirSync(resolve(ROOT, 'apps'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return [
    { base: '', ...manifest('package.json') },
    ...apps.map((app) => ({
      base: `apps/${app}`,
      ...manifest(`apps/${app}/package.json`),
    })),
  ];
}

async function main() {
  if (ARGUMENTS.some((argument) => !GATE_OPTIONS.has(argument)))
    throw new Error('Supported options: --json, --gate.');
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
  const entrypoints = declaredEntrypoints(
    entrypointManifests(),
    undefined,
    modules.map((module) => module.source),
  );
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
  if (ARGUMENTS.includes('--gate')) {
    const violations = gateViolations(unreachable);
    if (violations.length === 0) {
      console.log(
        `Reachability gate: ${product} product modules reachable; ${unreachable.length} unreachable module(s) exempted.`,
      );
      return;
    }
    console.error(
      `Reachability gate failed with ${violations.length} problem(s).`,
    );
    for (const problem of violations) console.error(problem);
    process.exitCode = 1;
    return;
  }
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
