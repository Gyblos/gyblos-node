import {
  BASELINE_PATH,
  proseLines,
  readManifests,
  readOptional,
  repositoryScope,
  trackedFiles,
  type DocPinBaseline,
  type DocsBaseline,
  type DocsIssue,
  type DocsSource,
} from './docs-repository';

export interface PinOwner {
  label: string;
  version: string;
  location: string;
  package?: string;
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
  instructions: number;
}

export interface RepositoryTree {
  files: ReadonlySet<string>;
  directories: ReadonlySet<string>;
}

export const INSTRUCTION_SOURCES =
  /^(?:AGENTS\.md|tests\/README\.md|\.agents\/skills\/[^/]+\/SKILL\.md)$/;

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

const DOCUMENTED_VERSION = '(\\d+(?:\\.\\d+)+)';
const MAJOR_ONLY_PINS = new Set(['pnpm']);
const PIN_PATTERNS: Record<string, string> = {
  Iroh: 'Iroh [^|\\n]*\\|\\s*(\\d+(?:\\.\\d+)+)',
  Node: '(?<![\\w@/-])Node(?:\\.js)? (\\d+(?:\\.\\d+)+)',
  semgrep: '(?<![\\w@/-])Semgrep (?:Community Edition )?(\\d+(?:\\.\\d+)+)',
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

function pinPatterns(owner: PinOwner): RegExp[] {
  const version = MAJOR_ONLY_PINS.has(owner.label)
    ? '(\\d+(?:\\.\\d+)*)'
    : DOCUMENTED_VERSION;
  const label =
    PIN_PATTERNS[owner.label] ??
    `(?<![\\w@/-])${escapeRegExp(owner.label)} ${version}`;
  const patterns = [new RegExp(label, 'g')];
  if (owner.package)
    patterns.push(
      new RegExp(
        `(?<![\\w/-])\`?${escapeRegExp(owner.package)}\`? ${DOCUMENTED_VERSION}`,
        'g',
      ),
    );
  return patterns;
}

function baselineAccepts(
  baseline: DocPinBaseline,
  owner: PinOwner,
  quoted: string,
): boolean {
  return baseline[owner.label]?.[quoted] === owner.version;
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
  baseline: DocPinBaseline = {},
): DocsIssue[] {
  const issues: DocsIssue[] = [];
  const seen = new Set<string>();
  const reported = new Set<string>();
  for (const row of proseLines(text)) {
    const line = row.line;
    const index = row.number - 1;
    for (const owner of owners)
      for (const pattern of pinPatterns(owner))
        for (const match of line.matchAll(pattern)) {
          const quoted = match[1];
          if (!quoted) continue;
          seen.add(`${owner.label}=${quoted}`);
          const key = `${index}:${owner.label}:${quoted}`;
          if (reported.has(key)) continue;
          reported.add(key);
          if (pinMatches(quoted, owner.version)) continue;
          if (baselineAccepts(baseline, owner, quoted)) continue;
          issues.push({
            source,
            line: index + 1,
            message: `"${owner.label} ${quoted}" does not match ${owner.label} ${owner.version} (${owner.location})`,
          });
        }
  }
  for (const [label, accepted] of Object.entries(baseline))
    for (const [quoted, version] of Object.entries(accepted))
      if (!seen.has(`${label}=${quoted}`))
        issues.push({
          source: BASELINE_PATH,
          line: 1,
          message: `baseline pin "${label} ${quoted}" no longer appears; remove it`,
        });
      else if (
        !owners.some(
          (owner) => owner.label === label && owner.version === version,
        )
      )
        issues.push({
          source: BASELINE_PATH,
          line: 1,
          message: `baseline pin "${label} ${quoted}" was recorded against ${version}; the owner now pins a different version`,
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

const PATH_TOKEN_EXTENSION =
  /\.(?:css|json|md|mdx|mjs|rs|sh|toml|ts|tsx|txt|yaml|yml)$/;
const PATH_TOKEN_PLACEHOLDER = /[<>{}*$…]/;
const PATH_TOKEN_SEPARATOR = /[\s,()]+/;
const PATH_TOKEN_EXTERNAL = /^[a-z][a-z0-9+.-]*:/i;

function pathToken(raw: string): string {
  return raw
    .replace(/[.,;:]+$/, '')
    .replace(/[#?].*$/, '')
    .replace(/:\d+(?:-\d+)?$/, '');
}

export function instructionPathIssues(
  text: string,
  source: string,
  tree: RepositoryTree,
): DocsIssue[] {
  const tops = new Set(
    [...tree.files, ...tree.directories].map(
      (path) => path.split('/')[0] ?? '',
    ),
  );
  const folders = new Set(
    [...tree.directories].map(
      (path) => path.replace(/\/$/, '').split('/').pop() ?? '',
    ),
  );
  const tracked = [...tree.files];
  const resolves = (token: string) =>
    tree.files.has(token) ||
    tree.directories.has(`${token.replace(/\/$/, '')}/`);
  const nearMiss = (token: string) => {
    const bare = token.replace(/\/$/, '');
    return tracked.some(
      (path) => path.endsWith(`/${bare}`) || path.includes(`/${bare}/`),
    );
  };
  const issues: DocsIssue[] = [];
  const reported = new Set<string>();
  for (const row of proseLines(text))
    for (const match of row.line.matchAll(/`([^`\n]+)`/g))
      for (const raw of (match[1] ?? '').split(PATH_TOKEN_SEPARATOR)) {
        const token = pathToken(raw);
        if (!token.includes('/')) continue;
        if (
          PATH_TOKEN_PLACEHOLDER.test(token) ||
          PATH_TOKEN_EXTERNAL.test(token)
        )
          continue;
        if (/^[/~]|^\.\./.test(token)) continue;
        const first = token.split('/')[0] ?? '';
        const named = PATH_TOKEN_EXTENSION.test(token) || token.endsWith('/');
        if (!named && !tops.has(first)) continue;
        if (resolves(token)) continue;
        if (!tops.has(first) && !folders.has(first) && !nearMiss(token))
          continue;
        const key = `${row.number}:${token}`;
        if (reported.has(key)) continue;
        reported.add(key);
        issues.push({
          source,
          line: row.number,
          message: `path "${token}" does not resolve from the repository root`,
        });
      }
  return issues;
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
        ...(entry.scope === 'dependency' ? { package: entry.owner } : {}),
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
  const instructions: DocsSource[] = [];
  for (const path of tracked.filter((entry) => INSTRUCTION_SOURCES.test(entry)))
    instructions.push({ path, text: await readOptional(root, path) });
  for (const source of instructions) {
    issues.push(...docTokenIssues(source.text, source.path, corpus));
    issues.push(...instructionPathIssues(source.text, source.path, scope));
  }
  for (const source of scope.docs)
    issues.push(
      ...stackPinIssues(
        source.text,
        source.path,
        pins,
        source.path === 'docs/stack.md' ? scope.baseline.stackPins : {},
      ),
    );
  if (!scope.docs.some((source) => source.path === 'docs/stack.md'))
    issues.push({
      source: 'docs/stack.md',
      line: 1,
      message:
        'the stack page is missing; the version pin check has nothing to read',
    });
  return {
    issues,
    docs: scope.docs.length,
    pins: pins.length,
    tokens: scope.docs.reduce(
      (total, source) => total + [...source.text.matchAll(/`[^`\n]+`/g)].length,
      0,
    ),
    instructions: instructions.length,
  };
}

export type { DocsBaseline, DocsIssue, DocsSource };
