import {
  LAB_PATH as LAB_PATH_SOURCE,
  PRODUCT_PATH as PRODUCT_PATH_SOURCE,
} from './config';

export const PRODUCT_ENTRYPOINTS = [
  'apps/node/src/bin.ts',
  'apps/buyer/src/desktop-worker.ts',
  'apps/desktop/src/main.ts',
  'apps/desktop/src/preload.ts',
  'apps/desktop/src/renderer.tsx',
  'apps/desktop/src/worker.ts',
  'apps/desktop/src/node-worker.ts',
  'apps/discovery-index/src/worker.ts',
  'apps/explorer/scheduled.ts',
  'apps/free-credits/src/worker.ts',
  'apps/metrics-collector/src/worker.ts',
  'apps/model-verifier/src/main.ts',
  'apps/receipt-collector/src/main.ts',
] as const;

const PRODUCT_ENTRYPOINT_DIRECTORIES = [
  'apps/desktop/scripts',
  'apps/discovery-index/scripts',
  'apps/docs/app',
  'apps/explorer/app',
  'apps/explorer/scripts',
] as const;

export const REACHABILITY_ROOTS = {
  PRODUCT: 'product',
  TESTS: 'tests',
  LAB: 'lab',
  TOOLING: 'tooling',
} as const;

export type ReachabilityRoot =
  (typeof REACHABILITY_ROOTS)[keyof typeof REACHABILITY_ROOTS];
export type ReachabilityConsumer = Exclude<
  ReachabilityRoot,
  typeof REACHABILITY_ROOTS.PRODUCT
>;

export interface ReachabilityModule {
  source: string;
  dependencies: readonly string[];
}

export interface UnreachableModule {
  source: string;
  roots: ReachabilityConsumer[];
}

const PRODUCT_PATH = new RegExp(PRODUCT_PATH_SOURCE);
const LAB_PATH = new RegExp(LAB_PATH_SOURCE);
const TOOLING_PATH = /^tooling\//;
const TEST_PATH = /(?:^|\/)test\//;
const TEST_FILE = /\.test\.tsx?$/;
const CONFIG_ENTRY = /^apps\/[^/]+\/[^/]+\.config\.tsx?$/;
const EXEMPTION_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NEXT_FRAMEWORK = 'next';
const NEXT_CONVENTION_SOURCES = [
  'middleware.ts',
  'src/middleware.ts',
  'next.config.ts',
] as const;

export function nextConventionEntrypoints(
  base: string,
  dependencies: readonly string[],
  present: readonly string[],
): string[] {
  if (!dependencies.includes(NEXT_FRAMEWORK)) return [];
  return NEXT_CONVENTION_SOURCES.map((source) => `${base}/${source}`)
    .filter((entry) => present.includes(entry))
    .sort((left, right) => left.localeCompare(right, 'en'));
}

export function isProductSource(source: string): boolean {
  return PRODUCT_PATH.test(source);
}

export function rootOf(source: string): ReachabilityRoot | null {
  if (
    TEST_FILE.test(source) ||
    TEST_PATH.test(source) ||
    source.startsWith('tests/')
  )
    return REACHABILITY_ROOTS.TESTS;
  if (LAB_PATH.test(source)) return REACHABILITY_ROOTS.LAB;
  if (TOOLING_PATH.test(source)) return REACHABILITY_ROOTS.TOOLING;
  if (PRODUCT_PATH.test(source)) return REACHABILITY_ROOTS.PRODUCT;
  return null;
}

function underEntrypointDirectory(source: string): boolean {
  return (
    CONFIG_ENTRY.test(source) ||
    PRODUCT_ENTRYPOINT_DIRECTORIES.some((directory) =>
      source.startsWith(`${directory}/`),
    )
  );
}

function rootsOf(
  modules: readonly ReachabilityModule[],
  root: ReachabilityRoot,
): string[] {
  return modules
    .filter((module) => rootOf(module.source) === root)
    .map((module) => module.source);
}

export function missingEntrypoints(
  modules: readonly ReachabilityModule[],
  entrypoints: readonly string[],
): string[] {
  const present = new Set(modules.map((module) => module.source));
  return entrypoints.filter((entry) => !present.has(entry)).sort();
}

function reverseGraph(
  modules: readonly ReachabilityModule[],
): ReadonlyMap<string, readonly string[]> {
  const reverse = new Map<string, string[]>();
  for (const module of modules)
    for (const dependency of module.dependencies)
      reverse.set(dependency, [
        ...(reverse.get(dependency) ?? []),
        module.source,
      ]);
  return reverse;
}

export function assertingSources(
  modules: readonly ReachabilityModule[],
  source: string,
  root: ReachabilityConsumer,
): string[] {
  const reverse = reverseGraph(modules);
  const seen = new Set<string>();
  const queue = [source];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || seen.has(current)) continue;
    seen.add(current);
    queue.push(...(reverse.get(current) ?? []));
  }
  return [...seen]
    .filter((candidate) => rootOf(candidate) === root)
    .sort((left, right) => left.localeCompare(right, 'en'));
}

function reachableFrom(
  graph: ReadonlyMap<string, readonly string[]>,
  entries: readonly string[],
): ReadonlySet<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const source = queue.pop();
    if (source === undefined || seen.has(source)) continue;
    seen.add(source);
    for (const dependency of graph.get(source) ?? [])
      if (!seen.has(dependency) && graph.has(dependency))
        queue.push(dependency);
  }
  return seen;
}

export function unreachableModules(
  modules: readonly ReachabilityModule[],
  entrypoints: readonly string[] = PRODUCT_ENTRYPOINTS,
): UnreachableModule[] {
  const graph = new Map(
    modules.map((module) => [module.source, module.dependencies] as const),
  );
  const product = reachableFrom(graph, [
    ...entrypoints,
    ...modules
      .filter((module) => underEntrypointDirectory(module.source))
      .map((module) => module.source),
  ]);
  const consumers = [
    REACHABILITY_ROOTS.TESTS,
    REACHABILITY_ROOTS.LAB,
    REACHABILITY_ROOTS.TOOLING,
  ].map(
    (root) => [root, reachableFrom(graph, rootsOf(modules, root))] as const,
  );
  const report: UnreachableModule[] = [];
  for (const module of modules) {
    if (rootOf(module.source) !== REACHABILITY_ROOTS.PRODUCT) continue;
    if (product.has(module.source)) continue;
    report.push({
      source: module.source,
      roots: consumers
        .filter(([, reached]) => reached.has(module.source))
        .map(([root]) => root),
    });
  }
  return report.sort((left, right) =>
    left.source.localeCompare(right.source, 'en'),
  );
}

export interface ReachabilityExemption {
  readonly source: string;
  readonly reason: string;
  readonly date: string;
}

export const REACHABILITY_EXEMPTIONS: readonly ReachabilityExemption[] = [
  {
    source: 'apps/desktop/src/ui/connection-state.ts',
    reason: 'test-only hook left after the unused Connections screen',
    date: '2026-12-14',
  },
  {
    source: 'apps/desktop/src/ui/startup-state.ts',
    reason: 'test-only startup state, deletion queued with its test',
    date: '2026-12-14',
  },
  {
    source: 'apps/desktop/src/wallet/index.ts',
    reason:
      'barrel only tests and tooling import; removal re-points 37 imports',
    date: '2026-12-14',
  },
  {
    source: 'apps/desktop/src/wallet/setup.ts',
    reason: 'test-only setup coordinator, removal waits on a founder decision',
    date: '2026-12-14',
  },
  {
    source: 'apps/metrics-collector/src/storage-memory.ts',
    reason: 'deliberate Worker test double, ownership undecided',
    date: '2026-12-14',
  },
  {
    source: 'packages/engine-ollama/src/artifacts.ts',
    reason: 'test-only lineage check superseded by the node-side verifier',
    date: '2026-12-14',
  },
  {
    source: 'packages/identity/src/codec.ts',
    reason: 'test and lab byte-level barrel, deletion queued',
    date: '2026-12-14',
  },
  {
    source: 'packages/protocol/src/receipt-upload-v2-parser.ts',
    reason: 'v2 receipt upload superseded by v1, removal needs approval',
    date: '2026-12-14',
  },
  {
    source: 'packages/protocol/src/receipt-upload-v2-types.ts',
    reason: 'v2 receipt upload superseded by v1, removal needs approval',
    date: '2026-12-14',
  },
  {
    source: 'packages/protocol/src/receipt-upload-v2.ts',
    reason: 'v2 receipt upload superseded by v1, removal needs approval',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-console/src/index.ts',
    reason: 'optional sink with no consumer; waits on the telemetry decision',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/constants.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/index.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/metrics.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/projection.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
  {
    source: 'packages/telemetry-otel/src/reader.ts',
    reason:
      'AGENTS.md keeps telemetry-otel until the founder approves its removal',
    date: '2026-12-14',
  },
];

export function gateViolations(
  unreachable: readonly UnreachableModule[],
  exemptions: readonly ReachabilityExemption[] = REACHABILITY_EXEMPTIONS,
): string[] {
  const exempt = new Set(exemptions.map((entry) => entry.source));
  const reported = new Set(unreachable.map((module) => module.source));
  const problems: string[] = [];
  for (const module of unreachable) {
    if (exempt.has(module.source)) continue;
    const roots =
      module.roots.length > 0 ? ` (${module.roots.join(', ')})` : '';
    problems.push(
      `unreachable from product entrypoints: ${module.source}${roots}`,
    );
  }
  for (const entry of exemptions) {
    if (
      entry.reason.trim() === '' ||
      !EXEMPTION_DATE.test(entry.date) ||
      Number.isNaN(Date.parse(entry.date))
    )
      problems.push(
        `exemption needs a reason and a YYYY-MM-DD date: ${entry.source}`,
      );
    if (!reported.has(entry.source))
      problems.push(`stale exemption: ${entry.source}`);
  }
  return problems.sort((left, right) => left.localeCompare(right, 'en'));
}

const SCRIPT_ENTRY = /\b(?:node|tsx)\b[^;&|]*?(\S+\.tsx?)\b/g;
const GLOB_CHARACTER = /[*?[\]{}]/;

export function scriptEntrypoints(
  scripts: Readonly<Record<string, string>>,
  base: string,
): string[] {
  const entries = new Set<string>();
  for (const command of Object.values(scripts)) {
    for (const match of command.matchAll(SCRIPT_ENTRY)) {
      const entry = match[1];
      if (entry === undefined || GLOB_CHARACTER.test(entry)) continue;
      if (entry.startsWith('/')) continue;
      const parts: string[] = [];
      let escaped = false;
      for (const part of `${base === '' ? '' : `${base}/`}${entry}`.split(
        '/',
      )) {
        if (part === '..') {
          if (parts.length === 0) escaped = true;
          else parts.pop();
        } else if (part !== '.' && part !== '') parts.push(part);
      }
      if (escaped) continue;
      const target = parts.join('/');
      if (target.length === 0 || target.startsWith('..')) continue;
      entries.add(target);
    }
  }
  return [...entries].sort();
}

export interface ManifestScripts {
  base: string;
  scripts: Readonly<Record<string, string>>;
  dependencies: readonly string[];
}

export type ManifestFields = Omit<ManifestScripts, 'base'>;

export function parseManifest(path: string, value: unknown): ManifestFields {
  if (typeof value !== 'object' || value === null)
    throw new Error(`Invalid manifest: ${path}`);
  const dependencies = (value as { dependencies?: unknown }).dependencies;
  if (
    dependencies !== undefined &&
    (typeof dependencies !== 'object' || dependencies === null)
  )
    throw new Error(`Invalid manifest dependencies: ${path}`);
  const scripts = (value as { scripts?: unknown }).scripts;
  if (
    scripts !== undefined &&
    (typeof scripts !== 'object' || scripts === null)
  )
    throw new Error(`Invalid manifest scripts: ${path}`);
  const entries: Record<string, string> = {};
  for (const [name, command] of Object.entries(scripts ?? {})) {
    if (typeof command !== 'string')
      throw new Error(`Invalid manifest script: ${path}`);
    entries[name] = command;
  }
  return {
    scripts: entries,
    dependencies: dependencies === undefined ? [] : Object.keys(dependencies),
  };
}

export function declaredEntrypoints(
  manifests: readonly ManifestScripts[],
  explicit: readonly string[] = PRODUCT_ENTRYPOINTS,
  present: readonly string[] = [],
): string[] {
  const entries = new Set<string>(explicit);
  for (const manifest of manifests) {
    for (const entry of scriptEntrypoints(manifest.scripts, manifest.base))
      if (isProductSource(entry)) entries.add(entry);
    for (const entry of nextConventionEntrypoints(
      manifest.base,
      manifest.dependencies,
      present,
    ))
      entries.add(entry);
  }
  return [...entries].sort();
}
