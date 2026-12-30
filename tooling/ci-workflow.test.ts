import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';

import { isRecord } from './boundaries/graph';

const ROOT = join(import.meta.dirname, '..');
const WORKFLOW = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const STATIC_JOBS = ['static', 'static-tools', 'static-tests'];
const CODE_PATH = "needs.changes.outputs.code == 'true'";
const DOCS_ONLY = "needs.changes.outputs.code != 'true'";
const OUTSIDE_LINT = ['typecheck', 'workers:check', 'docs:build', 'docs:test'];
const DOCS_ONLY_COMMANDS = [
  'comments:check',
  'typescript:check',
  'prettier',
  'cli-e2e:check',
];

type Step = { condition: string | null; commands: string[] };

const jobNames = [
  ...WORKFLOW.slice(WORKFLOW.indexOf('\njobs:\n')).matchAll(
    /\n {2}([a-z][a-z0-9-]*):\n/g,
  ),
].map((match) => match[1] ?? '');

function jobBlock(name: string): string {
  const start = WORKFLOW.indexOf(`\n  ${name}:\n`);
  assert.notEqual(start, -1, `ci.yml has no ${name} job`);
  const rest = WORKFLOW.slice(start + 1);
  const end = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n/);
  return end === -1 ? rest : rest.slice(0, end + 1);
}

function jobSteps(name: string): { header: string; steps: Step[] } {
  const block = jobBlock(name);
  const stepsAt = block.indexOf('\n    steps:\n');
  assert.notEqual(stepsAt, -1, `${name} has no steps`);
  const steps: Step[] = [];
  let current: Step | null = null;
  for (const line of block.slice(stepsAt).split('\n')) {
    const start = /^ {6}- (?:if|name|run|uses): (.*)$/.exec(line);
    if (start) {
      current = { condition: null, commands: [] };
      steps.push(current);
      const inline = /^(if|run|uses): (.*)$/.exec(
        line.trimStart().slice(2).trim(),
      );
      if (inline?.[1] === 'if') current.condition = (inline[2] ?? '').trim();
      else if (inline?.[1] === 'run')
        current.commands.push((inline[2] ?? '').trim());
      continue;
    }
    if (!current) continue;
    const key = /^ {8}(if|run): (.*)$/.exec(line);
    if (key?.[1] === 'if') current.condition = (key[2] ?? '').trim();
    else if (key?.[1] === 'run' && (key[2] ?? '') !== '|')
      current.commands.push((key[2] ?? '').trim());
    else if (/^ {10}\S/.test(line)) current.commands.push(line.trim());
  }
  return { header: block.slice(0, stepsAt), steps };
}

function commands(
  name: string,
  bucket: (condition: string | null) => boolean,
): string[] {
  return jobSteps(name)
    .steps.filter((step) => bucket(step.condition))
    .flatMap((step) => step.commands);
}

function codePath(condition: string | null): boolean {
  return condition === null || condition === CODE_PATH;
}

function docsOnly(condition: string | null): boolean {
  return condition === DOCS_ONLY;
}

function commandPattern(name: string): RegExp {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`pnpm (exec )?${escaped}(\\s|$)`);
}

function count(
  matches: (command: string) => boolean,
  commandsOf: (job: string) => string[],
): number {
  return STATIC_JOBS.filter((job) => commandsOf(job).some(matches)).length;
}

function lintMembers(): string[] {
  const root: unknown = JSON.parse(
    readFileSync(join(ROOT, 'package.json'), 'utf8'),
  );
  assert.ok(isRecord(root) && isRecord(root.scripts));
  const { lint } = root.scripts;
  assert.ok(typeof lint === 'string', 'package.json has no lint script');
  return lint
    .split(' && ')
    .map((command: string) =>
      command.startsWith('pnpm ') ? command.slice(5) : command,
    )
    .map((command: string) => command.split(' ')[0] ?? '');
}

void test('ci workflow: check aggregates every job the workflow defines', () => {
  const block = jobBlock('check');
  const start = block.indexOf('\n    needs:');
  assert.notEqual(start, -1, 'the check job lists no needs');
  const section = block.slice(start);
  const stop = section.indexOf('\n    runs-on:');
  const needs = section
    .slice(0, stop === -1 ? undefined : stop)
    .replace(/^\s*needs:/, '')
    .replace(/[[\],]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  assert.deepEqual(
    needs.sort(),
    jobNames.filter((name) => name !== 'check').sort(),
  );
});

void test('ci workflow: every lint member runs on the code path of exactly one static job', () => {
  assert.ok(lintMembers().length > 5);
  for (const member of [...lintMembers(), ...OUTSIDE_LINT]) {
    const pattern = commandPattern(member);
    assert.equal(
      count(
        (command) => pattern.test(command),
        (job) => commands(job, codePath),
      ),
      1,
      `${member} must run on the code path of exactly one static job`,
    );
  }
  assert.equal(
    count(
      (command) =>
        command.includes('node --import tsx --test "tests/docs-*.test.ts"'),
      (job) => commands(job, codePath),
    ),
    1,
    'the docs tests must run in exactly one static job',
  );
  for (const job of STATIC_JOBS)
    assert.doesNotMatch(
      commands(job, () => true).join('\n'),
      commandPattern('lint'),
      `${job} must not run all of pnpm lint`,
    );
});

void test('ci workflow: the docs-only subset still covers the same four checks', () => {
  const commandsOf = (job: string) => commands(job, docsOnly);
  for (const member of DOCS_ONLY_COMMANDS) {
    const pattern = commandPattern(member);
    assert.equal(
      count((command) => pattern.test(command), commandsOf),
      1,
      `${member} must run for a docs-only change`,
    );
  }
});

void test('ci workflow: tooling and docs run alongside the other static jobs', () => {
  for (const name of STATIC_JOBS)
    assert.match(jobSteps(name).header, /^    needs: changes$/m);
  assert.ok(commands('static-tests', codePath).includes('pnpm tooling:test'));
  assert.deepEqual(
    commands('static-tests', (condition) => condition === null).filter(
      (command) => command.includes('docs'),
    ),
    [
      'pnpm docs:build',
      'pnpm docs:test',
      'node --import tsx --test "tests/docs-*.test.ts"',
    ],
  );
});

void test('ci workflow: the static jobs carry no job-level condition, so every tier runs them', () => {
  for (const name of STATIC_JOBS) {
    const { header } = jobSteps(name);
    assert.doesNotMatch(header, /^ {4}if:/m, `${name} must run in every tier`);
    assert.doesNotMatch(header, /\btier\b/, `${name} must run in every tier`);
  }
});

void test('ci workflow: a push to develop repeats no suite the merge queue ran on that commit', () => {
  for (const name of ['test', 'lab', 'build', 'windows'])
    assert.match(
      jobSteps(name).header,
      /^ {4}if: .* && needs\.changes\.outputs\.tier != 'post-merge'$/m,
      `${name} must not run in the post-merge tier`,
    );
});

const WINDOWS_CONDITION =
  "needs.changes.outputs.windows == 'true' && needs.changes.outputs.tier != 'post-merge'";
const WINDOWS_CLI_TESTS = [
  'tests/windows-acl.test.ts',
  'tests/buyer-discovery-windows.test.ts',
  'tests/windows-seller.test.ts',
  'tests/process-lock-crash.test.ts',
  'tests/open-file-holders.test.ts',
];

void test('ci workflow: the Windows job runs on every change that reaches it outside post-merge', () => {
  assert.ok(
    jobSteps('windows')
      .header.split('\n')
      .includes(`    if: ${WINDOWS_CONDITION}`),
    'the windows job must be gated on the affected selection',
  );
});

void test('ci workflow: the Windows job runs the CLI tests together, including the seller', () => {
  const runs = commands('windows', () => true).filter((command) =>
    command.startsWith('node --import tsx --test '),
  );
  assert.ok(
    runs.some((command) => {
      const files = command.split(/\s+/);
      return WINDOWS_CLI_TESTS.every((file) => files.includes(file));
    }),
    `the windows job must run ${WINDOWS_CLI_TESTS.join(' ')} in one command`,
  );
});

void test('ci workflow: the build job runs every desktop preview test', () => {
  const pattern = 'lab/tools/desktop-preview/**/*.test.ts';
  assert.ok(globSync(pattern, { cwd: ROOT }).length > 0, 'no preview tests');
  const command = `node --import tsx --test "${pattern}"`;
  assert.ok(
    commands('build', (condition) => condition === null).includes(command),
    `the build job must always run ${command}`,
  );
});

function labFixtureFiles(output: string) {
  const line = jobBlock('lab')
    .split('\n')
    .find((row) => row.includes(`echo '${output}=true'`));
  assert.ok(line, `the lab job never selects ${output}`);
  const patterns = line
    .slice(0, line.indexOf(')'))
    .split('|')
    .map((pattern) => pattern.trim().replaceAll('*', ''));
  return labFiles.filter((file) =>
    patterns.some((pattern) => file.includes(pattern)),
  );
}

const labFiles = globSync('tests/lab/**/*.test.ts', { cwd: ROOT }).map((file) =>
  file.replaceAll('\\', '/'),
);

void test('ci workflow: a lab shard installs the coding agents for every test file that runs one', () => {
  const read = (file: string) => readFileSync(join(ROOT, file), 'utf8');
  const runners = globSync('tests/support/coding-agents/*.ts', { cwd: ROOT })
    .filter((file) => /codingAgentScenario|agentMissing/.test(read(file)))
    .map((file) => `coding-agents/${basename(file, '.ts')}'`);
  const selected = labFixtureFiles('coding_agents');
  const files = labFiles.filter((file) =>
    runners.some((runner) => read(file).includes(runner)),
  );
  assert.ok(files.length > 0, 'no lab test runs a coding agent');
  assert.deepEqual(
    files.filter((file) => !selected.includes(file)),
    [],
  );
});

void test('ci workflow: only shards with a legacy fixture consumer install the older buyer', () => {
  const consumers = labFiles.filter((file) =>
    readFileSync(join(ROOT, file), 'utf8').includes('CLI_E2E_ENV.legacyRoot'),
  );
  assert.ok(consumers.length);
  assert.deepEqual(labFixtureFiles('legacy_buyer'), consumers);
});

void test('ci workflow: a lab shard with a desktop journey runs it on a display, with the Electron sandbox on', () => {
  const journeys = labFiles.filter((file) =>
    readFileSync(join(ROOT, file), 'utf8').includes('JOURNEY_SKIP'),
  );
  assert.ok(journeys.length > 0, 'no lab test walks the desktop app');
  const selected = labFixtureFiles('desktop_journey');
  assert.deepEqual(
    journeys.filter((file) => !selected.includes(file)),
    [],
  );
  const chosen = "steps.selection.outputs.desktop_journey == 'true'";
  const prepared = commands('lab', (condition) => condition === chosen);
  for (const command of [
    'node apps/desktop/node_modules/electron/install.js',
    'sudo chown root:root "$sandbox"',
    'sudo chmod 4755 "$sandbox"',
    `echo 'GYBLOS_DESKTOP_JOURNEY=1' >> "$GITHUB_ENV"`,
  ])
    assert.ok(prepared.includes(command), `the lab job must run ${command}`);
  const block = jobBlock('lab');
  assert.ok(
    block.includes(
      `run: \${{ ${chosen} && 'xvfb-run -a' || '' }} node --import tsx tooling/ci-shards-cli.ts `,
    ),
    'the shard must run under xvfb-run when it has a journey',
  );
  assert.doesNotMatch(WORKFLOW, /--no-sandbox/);
});
