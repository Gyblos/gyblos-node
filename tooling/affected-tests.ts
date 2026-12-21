import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Selection = {
  tests: string[] | 'all';
  build: boolean;
  windows: boolean;
};

type Manifest = { dir: string; exports: unknown };

export const SHARD_COUNT = 3;
const SHARD_SECONDS = 600;
const NANOSECONDS = 1e9;
const ROOT_MARK = '<root>';
const EXTENSIONS = ['', '.ts', '.tsx', '/index.ts', '/index.tsx'];
const TEST_FILE = /^(?:tests|packages\/[^/]+\/test)\/.*\.test\.ts$/;
const PARSED = /\.(?:tsx?|sh)$/;
const SOURCE = /\.tsx?$/;
const UNUSUAL_NAME = /[^\x21-\x7e]/;
const PROSE = /\.mdx?$/;
const EVERYTHING = [
  /(?:^|\/)package\.json$/,
  /(?:^|\/)tsconfig[^/]*\.json$/,
  /^pnpm-/,
  /^patches\//,
  /^\.github\/(?:workflows\/ci\.yml$|scripts\/)/,
  /^tooling\/(?:affected-tests|ci-shards|test-suites)/,
];
const STATIC_ONLY = [
  /^tooling\/(?:ci-shard-durations|[\w-]*budget)\.json$/,
  /^tooling\/[\w-]+\/[\w.-]+\.json$/,
];
const BUILD_ROOTS = [
  /^apps\/desktop\//,
  /^lab\/tools\/desktop-preview\//,
  /^tooling\/native-build/,
  /^apps\/node\/src\/cli\.ts$/,
];
const WINDOWS_ROOTS = [
  /^tooling\/(?:native-build|npm-packages)/,
  /^apps\/node\/src\/cli\.ts$/,
  /^tests\/(?:windows-acl|buyer-discovery-windows|windows-seller|free-execution-iroh|iroh-transport|node-startup-failure)\.test\.ts$/,
  /^tests\/lab\/seller-daemon-files\.test\.ts$/,
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function targets(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return isRecord(value) ? Object.values(value).flatMap(targets) : [];
}

function exportTargets(exports: unknown, subpath: string): string[] {
  if (!isRecord(exports)) return subpath === '.' ? targets(exports) : [];
  const exact = exports[subpath];
  if (exact !== undefined) return targets(exact);
  return Object.entries(exports).flatMap(([key, value]) => {
    const [head = '', tail] = key.split('*');
    if (tail === undefined) return [];
    if (!subpath.startsWith(head) || !subpath.endsWith(tail)) return [];
    const middle = subpath.slice(head.length, subpath.length - tail.length);
    return targets(value).map((target) => target.replace('*', middle));
  });
}

function literalsOf(path: string, text: string): string[] {
  if (path.endsWith('.sh')) return text.split(/[^\w@./-]+/);
  const found = [...text.matchAll(/(['"`])([^'"`\n]+)\1/g)].map(
    (match) => match[2] ?? '',
  );
  const joined = [...text.matchAll(/(?:'[^'\n]+',\s*)+'[^'\n]+'/g)].map(
    (match) =>
      [...match[0].matchAll(/'([^'\n]+)'/g)].map((part) => part[1]).join('/'),
  );
  const scans = TEST_FILE.test(path) && /\b(?:readdir|glob)/.test(text);
  const segments = [
    ...(scans ? text : '').matchAll(
      /\b(?:join|resolve)\([^()']*'([\w.-]+)',?\s*\)/g,
    ),
  ].map((match) => `./${ROOT_MARK}/${match[1]}`);
  return [...found, ...joined, ...segments];
}

function patternOf(
  from: string,
  literal: string,
): { root: string; expression: RegExp } | undefined {
  const relative = literal.replace(/^\$\{[^}]*\}\//, '');
  const path = relative.startsWith('.')
    ? join(dirname(from), relative)
    : relative;
  if (!/^[\w.@-]+\//.test(path)) return undefined;
  const source = path
    .split(/(\*\*\/|\*+|\$\{[^}]*\})/)
    .map((part, index) => {
      if (index % 2 === 0) return part.replace(/[^\w/-]/g, '\\$&');
      if (part === '**/') return '(?:.*/)?';
      return part === '**' ? '.*' : '[^/]*';
    })
    .join('');
  return {
    root: path.split('/')[0] ?? '',
    expression: new RegExp(`^${source}$`),
  };
}

export function reverseGraph(
  files: readonly string[],
  read: (path: string) => string,
): Map<string, Set<string>> {
  const known = new Set(files);
  const directories = new Set<string>();
  const byName = new Map<string, string[]>();
  const byRoot = new Map<string, string[]>();
  const packages = new Map<string, Manifest>();
  for (const file of files) {
    const parts = file.split('/');
    for (let depth = 2; depth < parts.length; depth += 1)
      directories.add(parts.slice(0, depth).join('/'));
    const root = parts[0] ?? '';
    const siblings = byRoot.get(root) ?? [];
    siblings.push(file);
    byRoot.set(root, siblings);
    const name = parts.at(-1) ?? '';
    byName.set(name, [...(byName.get(name) ?? []), file]);
    if (!/^(?:packages|apps|lab)\/[^/]+\/package\.json$/.test(file)) continue;
    const manifest: unknown = JSON.parse(read(file));
    if (isRecord(manifest) && typeof manifest.name === 'string')
      packages.set(manifest.name, {
        dir: dirname(file),
        exports: manifest.exports,
      });
  }

  const locate = (path: string): string[] => {
    const clean = normalize(path).replace(/\/$/, '');
    const file = EXTENSIONS.map((end) => clean + end).find((candidate) =>
      known.has(candidate),
    );
    if (file) return [file];
    return directories.has(clean) ? [clean] : [];
  };
  const matching = (from: string, literal: string): string[] => {
    const pattern = patternOf(from, literal);
    const candidates = byRoot.get(pattern?.root ?? '') ?? [];
    return candidates.filter((file) => pattern?.expression.test(file));
  };
  const direct = (from: string, literal: string): string[] => {
    const rooted = literal.split(`./${ROOT_MARK}/`)[1];
    if (rooted) return byRoot.has(rooted) ? [rooted] : locate(rooted);
    if (/\*|\$\{/.test(literal)) return matching(from, literal);
    if (literal.startsWith('.')) return locate(join(dirname(from), literal));
    const [first = '', second = ''] = literal.split('/');
    const name = first.startsWith('@') ? `${first}/${second}` : first;
    const owner = packages.get(name);
    if (owner)
      return exportTargets(
        owner.exports,
        `.${literal.slice(name.length)}`,
      ).flatMap((target) => locate(join(owner.dir, target)));
    return literal.includes('/') ? locate(literal) : [];
  };
  const resolve = (from: string, literal: string): string[] => {
    const found = direct(from, literal);
    if (found.length > 0) return found;
    return byName.get(literal.split('/').at(-1) ?? '') ?? [];
  };

  const users = new Map<string, Set<string>>();
  for (const file of files.filter((path) => PARSED.test(path)))
    for (const literal of literalsOf(file, read(file)))
      for (const used of resolve(file, literal)) {
        if (used === file) continue;
        const known = users.get(used) ?? new Set<string>();
        known.add(file);
        users.set(used, known);
      }
  return users;
}

export function selectAffected(
  touched: readonly string[],
  files: readonly string[],
  read: (path: string) => string,
): Selection {
  const changed = touched.filter(
    (path) => !STATIC_ONLY.some((rule) => rule.test(path)),
  );
  const all: Selection = { tests: 'all', build: true, windows: true };
  if (
    changed.some(
      (path) =>
        UNUSUAL_NAME.test(path) || EVERYTHING.some((rule) => rule.test(path)),
    )
  )
    return all;
  const users = reverseGraph(files, read);
  const usersOf = (path: string): string[] => {
    const parts = path.split('/');
    return parts.flatMap((_, index) => [
      ...(users.get(parts.slice(0, index + 1).join('/')) ?? []),
    ]);
  };
  const named = (path: string): boolean => {
    const parts = path.split('/');
    return parts.some(
      (_, index) =>
        (index > 0 || parts.length === 1) &&
        users.has(parts.slice(0, index + 1).join('/')),
    );
  };
  if (
    changed.some(
      (path) => !SOURCE.test(path) && !PROSE.test(path) && !named(path),
    )
  )
    return all;
  const affected = new Set(changed);
  for (const path of affected)
    for (const user of usersOf(path)) affected.add(user);
  const reaches = (rules: readonly RegExp[]) =>
    [...affected].some((path) => rules.some((rule) => rule.test(path)));
  const present = new Set(files);
  return {
    tests: [...affected]
      .filter((path) => TEST_FILE.test(path) && present.has(path))
      .sort(),
    build: reaches(BUILD_ROOTS),
    windows: reaches(WINDOWS_ROOTS),
  };
}

export function shardIndexes(
  selection: Selection,
  lab: boolean,
  durations: Readonly<Record<string, number>>,
): number[] {
  const indexes = Array.from({ length: SHARD_COUNT }, (_, index) => index + 1);
  if (selection.tests === 'all') return indexes;
  const chosen = selection.tests.filter(
    (path) => path.startsWith('tests/lab/') === lab,
  );
  if (chosen.length === 0) return [];
  const seconds = chosen.reduce(
    (sum, path) => sum + (durations[path] ?? NANOSECONDS) / NANOSECONDS,
    0,
  );
  return indexes.slice(0, Math.ceil(seconds / SHARD_SECONDS));
}

export function harmlessManifestChange(before: string, after: string): boolean {
  const old: unknown = JSON.parse(before);
  const next: unknown = JSON.parse(after);
  if (!isRecord(old) || !isRecord(next)) return false;
  const rest = (manifest: Record<string, unknown>) =>
    JSON.stringify({ ...manifest, exports: null });
  if (rest(old) !== rest(next)) return false;
  const exports = isRecord(next.exports) ? next.exports : {};
  return isRecord(old.exports)
    ? Object.entries(old.exports).every(
        ([key, value]) =>
          JSON.stringify(exports[key]) === JSON.stringify(value),
      )
    : JSON.stringify(old.exports) === JSON.stringify(next.exports);
}

function git(...args: string[]): string[] {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: Infinity,
  })
    .split('\0')
    .filter(Boolean);
}

function main(): void {
  const { EVENT, TARGET, BASE, GITHUB_OUTPUT } = process.env;
  const scoped =
    EVENT === 'merge_group' ||
    (EVENT === 'pull_request' && TARGET === 'develop');
  let selection: Selection = { tests: 'all', build: true, windows: true };
  if (scoped && BASE) {
    const present = git('ls-files', '-z');
    const changed = git(
      'diff',
      '--no-renames',
      '--name-only',
      '-z',
      BASE,
      'HEAD',
    );
    const touched = changed.filter(
      (path) =>
        !(
          path.endsWith('package.json') &&
          present.includes(path) &&
          git('ls-tree', '-z', '--name-only', BASE, path).length > 0 &&
          harmlessManifestChange(
            execFileSync('git', ['show', `${BASE}:${path}`], {
              encoding: 'utf8',
            }),
            readFileSync(path, 'utf8'),
          )
        ),
    );
    const gone = new Set(changed.filter((path) => !present.includes(path)));
    selection = selectAffected(touched, [...present, ...gone], (path) =>
      gone.has(path) ? '{}' : readFileSync(path, 'utf8'),
    );
    if (selection.tests !== 'all')
      selection.tests = selection.tests.filter((path) => !gone.has(path));
  }
  const parsed: unknown = JSON.parse(
    readFileSync(new URL('./ci-shard-durations.json', import.meta.url), 'utf8'),
  );
  const durations: Record<string, number> = {};
  for (const [path, value] of Object.entries(isRecord(parsed) ? parsed : {}))
    if (typeof value === 'number') durations[path] = value;
  const { tests, build, windows } = selection;
  const outputs = {
    tests: tests === 'all' ? tests : tests.join(' '),
    test_shards: JSON.stringify(shardIndexes(selection, false, durations)),
    lab_shards: JSON.stringify(shardIndexes(selection, true, durations)),
    build: String(build),
    windows: String(windows),
  };
  const lines = Object.entries(outputs).map(
    ([key, value]) => `${key}=${value}`,
  );
  if (GITHUB_OUTPUT) appendFileSync(GITHUB_OUTPUT, lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
