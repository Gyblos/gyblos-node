import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

export interface DocsIssue {
  source: string;
  line: number;
  message: string;
}

export type DocPinBaseline = Record<string, Record<string, string>>;

export interface DocsBaseline {
  stackPins: DocPinBaseline;
  brokenLinks: readonly string[];
  unresolvedPaths: readonly string[];
}

export interface DocsSource {
  path: string;
  text: string;
}

export interface RepositoryScope {
  baseline: DocsBaseline;
  files: ReadonlySet<string>;
  directories: ReadonlySet<string>;
  linked: DocsSource[];
  docs: DocsSource[];
}

export const BASELINE_PATH = 'tests/support/docs-baseline.json';
export const DOC_SOURCES =
  /^(?:AGENTS\.md|tests\/README\.md|docs\/.+\.md|\.agents\/skills\/.+\.md)$/;
export const DOC_PATH_SOURCES =
  /^(?:AGENTS\.md|docs\/.+\.md|\.agents\/skills\/[^/]+\/SKILL\.md)$/;

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;

export function proseLines(text: string): { line: string; number: number }[] {
  const lines: { line: string; number: number }[] = [];
  let fence: string | undefined;
  text.split('\n').forEach((line, index) => {
    const opening = FENCE.exec(line);
    if (opening) {
      const marker = opening[1] ?? '';
      if (fence === undefined) fence = marker;
      else if (marker.length >= fence.length && marker[0] === fence[0])
        fence = undefined;
      return;
    }
    if (fence !== undefined) return;
    lines.push({ line, number: index + 1 });
  });
  return lines;
}

export function trackedFiles(root: string): string[] {
  return execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((path) => path.length > 0);
}

export async function readOptional(
  root: string,
  path: string,
): Promise<string> {
  try {
    return await readFile(join(root, path), 'utf8');
  } catch {
    return '';
  }
}

function parseBaseline(raw: string): DocsBaseline {
  const value: unknown = JSON.parse(raw);
  if (typeof value !== 'object' || value === null)
    throw new Error(`${BASELINE_PATH}: expected an object`);
  const record = value as Record<string, unknown>;
  const stackPins: DocPinBaseline = {};
  const pins = record.stackPins;
  if (typeof pins !== 'object' || pins === null)
    throw new Error(`${BASELINE_PATH}: stackPins must be an object`);
  for (const [label, accepted] of Object.entries(pins)) {
    if (typeof accepted !== 'object' || accepted === null)
      throw new Error(`${BASELINE_PATH}: stackPins.${label} must be an object`);
    const versions: Record<string, string> = {};
    for (const [quoted, owner] of Object.entries(accepted))
      if (typeof owner === 'string') versions[quoted] = owner;
    stackPins[label] = versions;
  }
  const list = (key: string): string[] => {
    const entries = record[key];
    if (!Array.isArray(entries))
      throw new Error(`${BASELINE_PATH}: ${key} must be an array`);
    return entries.filter(
      (entry): entry is string => typeof entry === 'string',
    );
  };
  return {
    stackPins,
    brokenLinks: list('brokenLinks'),
    unresolvedPaths: list('unresolvedPaths'),
  };
}

export interface ManifestVersion {
  version: string;
  location: string;
}

export interface Manifests {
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

export async function readManifests(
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

export async function repositoryScope(root: string): Promise<RepositoryScope> {
  const baseline = parseBaseline(
    await readFile(join(root, BASELINE_PATH), 'utf8'),
  );
  const tracked = trackedFiles(root);
  const files = new Set(tracked);
  const directories = new Set<string>();
  for (const path of tracked) {
    let directory = posix.dirname(path);
    while (directory !== '.') {
      directories.add(`${directory}/`);
      directory = posix.dirname(directory);
    }
  }
  const linked: DocsSource[] = [];
  const docs: DocsSource[] = [];
  for (const path of tracked) {
    if (!DOC_SOURCES.test(path)) continue;
    const source = { path, text: await readOptional(root, path) };
    linked.push(source);
    if (/^docs\/.+\.md$/.test(path)) docs.push(source);
  }
  return { baseline, files, directories, linked, docs };
}
