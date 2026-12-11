import {
  BASELINE_PATH,
  readOptional,
  repositoryScope,
  trackedFiles,
  type DocsBaseline,
  type DocsIssue,
  type DocsSource,
} from './docs-repository';

export interface PinOwner {
  label: string;
  version: string;
  location: string;
}

export interface DocsCorpus {
  scripts: ReadonlySet<string>;
  code: string;
  cli: string;
}

export interface DocsDriftReport {
  issues: DocsIssue[];
  docs: number;
  pins: number;
  tokens: number;
}

export const STACK_PIN_OWNERS = [
  { label: 'TS', owner: 'typescript', scope: 'dependency' },
  { label: 'Node', owner: 'engines.node', scope: 'root' },
  { label: 'pnpm', owner: 'packageManager', scope: 'root' },
  { label: 'kit', owner: '@solana/kit', scope: 'dependency' },
  { label: 'litesvm', owner: 'litesvm', scope: 'dependency' },
  { label: 'Iroh', owner: '@number0/iroh', scope: 'dependency' },
  { label: 'express', owner: 'express', scope: 'dependency' },
  {
    label: 'tokenizers',
    owner: '@huggingface/tokenizers',
    scope: 'dependency',
  },
  { label: 'hono', owner: 'hono', scope: 'dependency' },
  { label: 'drizzle-orm', owner: 'drizzle-orm', scope: 'dependency' },
  { label: 'electron', owner: 'electron', scope: 'dependency' },
  { label: 'react', owner: 'react', scope: 'dependency' },
  { label: 'next', owner: 'next', scope: 'dependency' },
  { label: 'fumadocs-core', owner: 'fumadocs-core', scope: 'dependency' },
  {
    label: 'sdk-metrics',
    owner: '@opentelemetry/sdk-metrics',
    scope: 'dependency',
  },
  { label: 'eslint', owner: 'eslint', scope: 'dependency' },
  { label: 'prettier', owner: 'prettier', scope: 'dependency' },
  { label: 'semgrep', owner: 'semgrep/semgrep', scope: 'image' },
] as const;

const DOCUMENTED_VERSION = /(\d+(?:\.\d+)+)/;
const PIN_PATTERNS: Record<string, string> = {
  Iroh: 'Iroh [^|\\n]*\\|\\s*(\\d+(?:\\.\\d+)+)',
};
const PNPM_BUILTINS = new Set([
  'add',
  'deploy',
  'diff',
  'dlx',
  'exec',
  'init',
  'install',
  'link',
  'list',
  'patch',
  'prune',
  'publish',
  'remove',
  'run',
  'unlink',
  'up',
  'update',
  'version',
  'why',
  'workspace',
  'workspaces',
]);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function flagPattern(name: string): RegExp {
  return new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`);
}

export function pinMatches(quoted: string, version: string): boolean {
  if (quoted === version) return true;
  return version.startsWith(`${quoted}.`);
}

export function stackPinIssues(
  text: string,
  source: string,
  owners: readonly PinOwner[],
  baseline: Record<string, readonly string[]> = {},
): DocsIssue[] {
  const issues: DocsIssue[] = [];
  const seen = new Set<string>();
  text.split('\n').forEach((line, index) => {
    for (const owner of owners) {
      const pattern = new RegExp(
        PIN_PATTERNS[owner.label] ??
          `(?<![\\w@/-])${escapeRegExp(owner.label)} ${DOCUMENTED_VERSION.source}`,
        'g',
      );
      for (const match of line.matchAll(pattern)) {
        const quoted = match[1];
        if (!quoted) continue;
        seen.add(`${owner.label}=${quoted}`);
        if (pinMatches(quoted, owner.version)) continue;
        if ((baseline[owner.label] ?? []).includes(quoted)) continue;
        issues.push({
          source,
          line: index + 1,
          message: `"${owner.label} ${quoted}" does not match ${owner.label} ${owner.version} (${owner.location})`,
        });
      }
    }
  });
  for (const [label, values] of Object.entries(baseline))
    for (const value of values)
      if (!seen.has(`${label}=${value}`))
        issues.push({
          source: BASELINE_PATH,
          line: 1,
          message: `baseline pin "${label} ${value}" no longer appears; remove it`,
        });
  return issues;
}

export function docTokenIssues(
  text: string,
  source: string,
  corpus: DocsCorpus,
): DocsIssue[] {
  const issues: DocsIssue[] = [];
  text.split('\n').forEach((line, index) => {
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      const span = match[1] ?? '';
      const at = index + 1;
      const script = /^pnpm ([a-z][a-z0-9:_-]*)(?:\s|$)/.exec(span);
      if (script?.[1] && !PNPM_BUILTINS.has(script[1])) {
        if (!corpus.scripts.has(script[1]))
          issues.push({
            source,
            line: at,
            message: `\`pnpm ${script[1]}\` is not a script in any tracked package.json`,
          });
        continue;
      }
      const variable = /^(GYBLOS_[A-Z0-9_]+)$/.exec(span);
      if (variable?.[1]) {
        if (!new RegExp(`\\b${variable[1]}\\b`).test(corpus.code))
          issues.push({
            source,
            line: at,
            message: `\`${variable[1]}\` is not read by any tracked source`,
          });
        continue;
      }
      const route = /^(\/v1\/[A-Za-z0-9/:._-]+)$/.exec(span);
      if (route?.[1]) {
        if (
          !new RegExp(`['"\`]${escapeRegExp(route[1])}['"\`]`).test(corpus.code)
        )
          issues.push({
            source,
            line: at,
            message: `\`${route[1]}\` is not a route literal in a tracked source`,
          });
        continue;
      }
      if (/\bgyblos [^`]*--[a-z]/.test(span))
        for (const flag of span.matchAll(/(?:^|\s)(--[a-z][a-z0-9-]*)/g)) {
          const name = flag[1];
          if (name && !flagPattern(name).test(corpus.cli))
            issues.push({
              source,
              line: at,
              message: `\`${name}\` is not a flag of the gyblos command line`,
            });
        }
    }
  });
  return issues;
}

interface ManifestVersion {
  version: string;
  location: string;
}

interface Manifests {
  versions: Map<string, ManifestVersion>;
  roots: Map<string, ManifestVersion>;
  scripts: Set<string>;
}

function dependencyVersions(
  manifests: ReadonlyMap<string, string>,
): Map<string, ManifestVersion> {
  const versions = new Map<string, ManifestVersion>();
  for (const [path, text] of manifests) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;
    const manifest = parsed as Record<string, unknown>;
    for (const field of [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
    ]) {
      const section = manifest[field];
      if (typeof section !== 'object' || section === null) continue;
      for (const [name, version] of Object.entries(section))
        if (typeof version === 'string' && !versions.has(name))
          versions.set(name, {
            version,
            location: `${field}.${name} in ${path}`,
          });
    }
  }
  return versions;
}

function rootVersions(
  rootManifest: string,
  semgrepWorkflow: string,
): Map<string, ManifestVersion> {
  const versions = new Map<string, ManifestVersion>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rootManifest);
  } catch {
    return versions;
  }
  if (typeof parsed !== 'object' || parsed === null) return versions;
  const manifest = parsed as Record<string, unknown>;
  const engines = manifest.engines;
  if (typeof engines === 'object' && engines !== null) {
    const node = (engines as Record<string, unknown>).node;
    if (typeof node === 'string')
      versions.set('engines.node', {
        version: node.replace(/^[^\d]*/, ''),
        location: 'engines.node in package.json',
      });
  }
  if (typeof manifest.packageManager === 'string') {
    const version = manifest.packageManager.split('@')[1];
    if (version)
      versions.set('packageManager', {
        version,
        location: 'packageManager in package.json',
      });
  }
  const image = /semgrep\/semgrep:(\d+(?:\.\d+)+)@/.exec(semgrepWorkflow);
  if (image?.[1])
    versions.set('semgrep/semgrep', {
      version: image[1],
      location: '.github/workflows/semgrep.yml',
    });
  return versions;
}

async function readManifests(
  root: string,
  tracked: readonly string[],
): Promise<Manifests> {
  const texts = new Map<string, string>();
  for (const path of tracked
    .filter((entry) => entry.endsWith('package.json'))
    .sort((left, right) => left.split('/').length - right.split('/').length))
    texts.set(path, await readOptional(root, path));
  const scripts = new Set<string>();
  for (const text of texts.values()) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null) continue;
    const section = (parsed as Record<string, unknown>).scripts;
    if (typeof section !== 'object' || section === null) continue;
    for (const name of Object.keys(section)) scripts.add(name);
  }
  return {
    versions: dependencyVersions(texts),
    roots: rootVersions(
      texts.get('package.json') ?? '',
      await readOptional(root, '.github/workflows/semgrep.yml'),
    ),
    scripts,
  };
}

async function codeText(
  root: string,
  paths: readonly string[],
): Promise<string> {
  const parts: string[] = [];
  for (const path of paths) parts.push(await readOptional(root, path));
  return parts.join('\n');
}

export async function checkDocsDrift(root: string): Promise<DocsDriftReport> {
  const scope = await repositoryScope(root);
  const tracked = trackedFiles(root);
  const manifests = await readManifests(root, tracked);
  const pins: PinOwner[] = [];
  for (const entry of STACK_PIN_OWNERS) {
    const found =
      entry.scope === 'dependency'
        ? manifests.versions.get(entry.owner)
        : manifests.roots.get(entry.owner);
    if (found)
      pins.push({
        label: entry.label,
        version: found.version,
        location: found.location,
      });
  }
  const corpus: DocsCorpus = {
    scripts: manifests.scripts,
    code: await codeText(
      root,
      tracked.filter(
        (path) =>
          /\.(?:sh|ts|tsx|json|ya?ml)$/.test(path) &&
          !path.startsWith('docs/') &&
          !path.startsWith('apps/docs/content/'),
      ),
    ),
    cli: await codeText(
      root,
      tracked.filter((path) =>
        /^(?:apps\/node\/src|packages\/(?:buyer|node)\/src)\//.test(path),
      ),
    ),
  };
  const issues: DocsIssue[] = [];
  for (const source of scope.docs)
    issues.push(...docTokenIssues(source.text, source.path, corpus));
  const stack: DocsSource | undefined = scope.docs.find(
    (source) => source.path === 'docs/stack.md',
  );
  if (stack)
    issues.push(
      ...stackPinIssues(stack.text, stack.path, pins, scope.baseline.stackPins),
    );
  return {
    issues,
    docs: scope.docs.length,
    pins: pins.length,
    tokens: scope.docs.reduce(
      (total, source) => total + [...source.text.matchAll(/`[^`\n]+`/g)].length,
      0,
    ),
  };
}

export type { DocsBaseline, DocsIssue, DocsSource };
