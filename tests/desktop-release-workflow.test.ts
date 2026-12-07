import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { WINDOWS } from '@gyblos/runtime/private-mode';

import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const WORKFLOW = '.github/workflows/release-seller-image.yml';
const read = (path: string) =>
  readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

const DESKTOP_SIGNING_SECRETS = [
  'MACOS_CERTIFICATE',
  'MACOS_CERTIFICATE_PASSWORD',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER_ID',
  'WINDOWS_SIGNING_STOREPASS',
  'WINDOWS_SIGNING_KEYPASS',
  'AZURE_TENANT_ID',
  'AZURE_CLIENT_ID',
  'AZURE_CLIENT_SECRET',
];

void test('the desktop app is packaged after the release exists and signs only outside pull requests', () => {
  const workflow = read(WORKFLOW);
  assert.match(
    workflow,
    new RegExp(
      `desktop:\\n {4}needs: publish\\n {4}uses: \\./\\.github/workflows/desktop-packages\\.yml\\n {4}with:\\n {6}tag: \\$\\{\\{ github\\.ref_name \\}\\}\\n {4}secrets:\\n${DESKTOP_SIGNING_SECRETS.map((name) => ` {6}${name}: \\$\\{\\{ secrets\\.${name} \\}\\}\\n`).join('')} {4}permissions:\\n {6}contents: write\\n`,
    ),
  );
  const desktop = read('.github/workflows/desktop-packages.yml');
  assert.match(
    desktop,
    /publish:\n(?: {4}.*\n)*? {4}needs: \[linux, smoke-macos, smoke-windows\]\n/,
  );
  for (const job of ['sign-macos', 'sign-windows'])
    assert.match(
      desktop,
      new RegExp(
        `\\n {2}${job}:\\n(?: {4}.*\\n)*? {4}needs: \\[macos, linux\\]\\n`,
      ),
    );
  assert.match(
    desktop,
    /perl -e 'alarm 120; exec @ARGV' \.\/Gyblos\.app\/Contents\/MacOS\/gyblos-desktop --smoke/,
  );
  assert.match(
    desktop,
    /if: env\.SIGNING == 'true'\n {8}run: spctl --assess --type execute app\/Gyblos-darwin-arm64\/Gyblos\.app\n/,
  );
  assert.match(desktop, /timeout 120 xvfb-run -a gyblos-desktop --smoke/);
  assert.match(
    desktop,
    /Start-Process -FilePath \$exe\.FullName -ArgumentList '--smoke' -Wait -PassThru/,
  );
  assert.match(desktop, /if \(\$run\.ExitCode -ne 0\) \{ throw/);
  assert.doesNotMatch(desktop, /--no-sandbox/);
  assert.deepEqual(
    new Set(
      [...desktop.matchAll(/secrets\.([A-Z_]+)/g)].map((match) => match[1]),
    ),
    new Set([...DESKTOP_SIGNING_SECRETS, 'GITHUB_TOKEN']),
  );
  assert.deepEqual(
    [...desktop.matchAll(/^ {4}environment: (.+)$/gm)].map((match) => match[1]),
    [
      "${{ github.event_name != 'pull_request' && 'desktop-signing' || '' }}",
      "${{ github.event_name != 'pull_request' && 'desktop-signing' || '' }}",
    ],
  );
  assert.doesNotMatch(desktop, /id-token/);
  assert.ok(
    desktop.includes(
      `    secrets:\n${DESKTOP_SIGNING_SECRETS.map((name) => `      ${name}:\n        required: false\n`).join('')}`,
    ),
  );
  const gates = [...desktop.matchAll(/^ {6}SIGNING: (.+)$/gm)].map(
    (match) => match[1],
  );
  assert.deepEqual(
    gates
      .slice(0, 2)
      .map((gate) =>
        gate?.startsWith("${{ github.event_name != 'pull_request' && "),
      ),
    [true, true],
  );
  assert.deepEqual(gates.slice(2), [
    '${{ needs.sign-macos.outputs.signed }}',
    '${{ needs.sign-windows.outputs.signed }}',
  ]);
  const publish = workflowJobs(desktop).get('publish') ?? '';
  assert.doesNotMatch(publish, /pattern:/);
  assert.deepEqual(
    [...publish.matchAll(/^ {10}name: (desktop-[a-z0-9-]+)$/gm)].map(
      (match) => match[1],
    ),
    ['desktop-linux-x64', 'desktop-win32-x64', 'desktop-darwin-arm64'],
  );
  for (const line of desktop.split('\n').filter((text) => SECRET.test(text)))
    assert.match(
      line,
      /^ {6}SIGNING: \$\{\{ github\.event_name != 'pull_request' && \((secrets|vars)\.|^ {10}[A-Z_]+: \$\{\{ secrets\.[A-Z_]+ \}\}$/,
    );
});

const SECRET = /\$\{\{[^}]*\bsecrets\b(?!\.GITHUB_TOKEN\b)/;

function workflowJobs(workflow: string): Map<string, string> {
  const jobs = new Map<string, string>();
  const body = workflow.slice(workflow.indexOf('\njobs:\n'));
  for (const job of body.split(/\n(?= {2}[a-z][a-z0-9-]*:\n)/).slice(1))
    jobs.set(/^ {2}([a-z][a-z0-9-]*):/.exec(job)?.[1] ?? '', job);
  return jobs;
}

function runCommands(job: string): string[] {
  const lines = job.split('\n');
  const commands: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const run = /^( *(?:- )?)run: (.*)$/.exec(lines[index] ?? '');
    if (!run) continue;
    const [, key = '', value = ''] = run;
    if (!/^[|>][-+]?$/.test(value)) {
      commands.push(value.replace(/^(['"])(.*)\1$/, '$2'));
      continue;
    }
    while (index + 1 < lines.length) {
      const next = lines[index + 1] ?? '';
      if (next.trim() && next.length - next.trimStart().length <= key.length)
        break;
      index += 1;
      if (next.trim()) commands.push(next.trim());
    }
  }
  return commands;
}

const steps = (job: string) => job.split(/\n(?= {6}- )/).slice(1);
const stepName = (step: string) => /^ {6}- name: (.+)$/m.exec(step)?.[1] ?? '';

const signingJobs = (jobs: Map<string, string>) =>
  [...jobs].filter(
    ([, job]) => /^ {4}environment:/m.test(job) || SECRET.test(job),
  );

void test('jobs that can reach the signing secrets run no dependency install scripts and build nothing', () => {
  const jobs = workflowJobs(read('.github/workflows/desktop-packages.yml'));
  const signing = signingJobs(jobs);
  const tools =
    /(?:^|[\s;&|(`'"/])(?:pnpm|pnpx|npm|npx|yarn|corepack|bun|node)(?=[\s'"`;)]|$)/;
  const actions =
    /^ {6}- uses: (?:actions\/checkout|pnpm\/action-setup|actions\/setup-node|actions\/download-artifact|actions\/upload-artifact)@[0-9a-f]{40}(?: # v[\d.]+)?$/;
  const allowed = [
    /^pnpm install --frozen-lockfile --ignore-scripts$/,
    /^node --import tsx scripts\/sign\.ts --target (?:darwin-arm64|win32-x64)$/,
    /^node --import tsx scripts\/package\.ts --target (?:darwin-arm64|win32-x64) --archive-only$/,
  ];
  for (const [name, job] of signing) {
    const commands = runCommands(job).filter((command) => tools.test(command));
    for (const command of commands)
      assert.ok(
        allowed.some((rule) => rule.test(command)),
        `${name} runs ${command}`,
      );
    assert.equal(
      commands.filter((command) => command.startsWith('pnpm install')).length,
      1,
      name,
    );
    for (const uses of job.match(/^.*\buses:.*$/gm) ?? [])
      assert.match(uses, actions, name);
    assert.doesNotMatch(
      job,
      /run_install|GITHUB_ENV|GITHUB_PATH|GITHUB_STEP_SUMMARY|node_modules|^ +shell:/m,
      name,
    );
    for (const output of job.match(/^.*GITHUB_OUTPUT.*$/gm) ?? [])
      assert.equal(
        output.trim(),
        'echo "identity=$identity" >> "$GITHUB_OUTPUT"',
        name,
      );
  }
  assert.deepEqual(
    signing.map(([name]) => name),
    ['sign-macos', 'sign-windows'],
  );
});

void test(
  'each signing job unpacks its unsigned archive into a fresh checkout',
  { skip: WINDOWS },
  async () => {
    const jobs = workflowJobs(read('.github/workflows/desktop-packages.yml'));
    const run = promisify(execFile);
    for (const { job, target, app } of [
      { job: 'sign-macos', target: 'darwin-arm64', app: 'Gyblos-darwin-arm64' },
      {
        job: 'sign-windows',
        target: 'win32-x64',
        app: 'gyblos-desktop-win32-x64',
      },
    ]) {
      const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-unpack-'));
      try {
        await mkdir(join(root, 'source', app), { recursive: true });
        await writeFile(join(root, 'source', app, 'synthetic'), target);
        await mkdir(join(root, 'runner/unsigned'), { recursive: true });
        await run(
          'zip',
          [
            '-qry',
            join(root, `runner/unsigned/gyblos-desktop-${target}.zip`),
            app,
          ],
          { cwd: join(root, 'source') },
        );
        await mkdir(join(root, 'checkout'));
        const unpack = steps(jobs.get(job) ?? '').find(
          (step) => stepName(step) === 'Unpack',
        );
        await run('sh', ['-ec', runCommands(unpack ?? '').join('\n')], {
          cwd: join(root, 'checkout'),
          env: { PATH: process.env.PATH, RUNNER_TEMP: join(root, 'runner') },
        });
        assert.equal(
          await readFile(
            join(root, 'checkout/apps/desktop/dist/packages', app, 'synthetic'),
            'utf8',
          ),
          target,
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  },
);

void test('no desktop job runs dependency install scripts, and the unsigned packages outlive the 30-day signing approval wait', () => {
  const workflow = read('.github/workflows/desktop-packages.yml');
  const installs = [...workflowJobs(workflow)].flatMap(([name, job]) =>
    runCommands(job)
      .filter((command) => /\bpnpm install\b/.test(command))
      .map((command) => `${name}: ${command}`),
  );
  assert.equal(installs.length, 4);
  for (const install of installs)
    assert.match(
      install,
      /: pnpm install --frozen-lockfile --ignore-scripts$/,
      install,
    );
  const unsigned = [
    ...workflow.matchAll(/name: (unsigned-[a-z0-9-]+)\n(?: {10}.*\n)*/g),
  ];
  assert.deepEqual(
    unsigned.map((match) => match[1]),
    [
      'unsigned-darwin-arm64',
      'unsigned-win32-x64',
      'unsigned-darwin-arm64',
      'unsigned-win32-x64',
    ],
  );
  for (const [upload] of unsigned.filter(([text]) => /path: apps/.test(text)))
    assert.match(upload, /retention-days: 30\n/);
});

void test('each signing secret reaches only the step that uses it, and the keychain is removed before anything else runs', () => {
  const jobs = workflowJobs(read('.github/workflows/desktop-packages.yml'));
  for (const [name, job] of signingJobs(jobs))
    for (const step of steps(job).filter((text) => /\bsecrets\b/.test(text)))
      assert.match(stepName(step), /^(?:Import the Developer ID|Sign)$/, name);
  const mac = steps(jobs.get('sign-macos') ?? '');
  const names = mac.map(stepName);
  const removal = names.indexOf('Remove the Developer ID');
  assert.equal(removal, names.indexOf('Sign') + 1);
  assert.equal(names.indexOf('Import the Developer ID'), removal - 2);
  assert.match(mac[removal] ?? '', /if: always\(\) && env\.SIGNING == 'true'/);
  assert.match(mac[removal] ?? '', /security delete-keychain/);
  assert.equal(names.indexOf('Archive'), removal + 1);
  const windows = steps(jobs.get('sign-windows') ?? '');
  const jsign = windows.find((step) => stepName(step) === 'Install jsign');
  assert.match(jsign ?? '', /sha256sum --strict -c -/);
  assert.ok(
    windows.indexOf(jsign ?? '') < windows.map(stepName).indexOf('Sign'),
  );
  for (const name of ['macos', 'linux'])
    assert.doesNotMatch(jobs.get(name) ?? '', /environment:|secrets\./, name);
});

void test('any part of a platform signing setup turns signing on, so a partial one fails instead of shipping unsigned', () => {
  const desktop = read('.github/workflows/desktop-packages.yml');
  const [mac = '', windows = ''] = [
    ...desktop.matchAll(/^ {6}SIGNING: (.+)$/gm),
  ].map((match) => match[1]);
  const anyOf = (gate: string) =>
    /^\$\{\{ github\.event_name != 'pull_request' && \((.+)\) \}\}$/
      .exec(gate)?.[1]
      ?.split(' || ')
      .sort();
  const set = (names: string[]) => names.map((name) => `${name} != ''`).sort();
  assert.deepEqual(
    anyOf(mac),
    set(
      DESKTOP_SIGNING_SECRETS.filter((secret) =>
        /^(MACOS|APPLE)_/.test(secret),
      ).map((name) => `secrets.${name}`),
    ),
  );
  assert.deepEqual(
    anyOf(windows),
    set([
      ...['STORETYPE', 'KEYSTORE', 'ALIAS'].map(
        (name) => `vars.WINDOWS_SIGNING_${name}`,
      ),
      ...DESKTOP_SIGNING_SECRETS.filter((secret) =>
        /^(WINDOWS|AZURE)_/.test(secret),
      ).map((name) => `secrets.${name}`),
    ]),
  );
});

void test('the macOS smoke mounts the disk image, checks its Applications shortcut, verifies the image and its app when signing is on, and starts the app from it', () => {
  const smoke = steps(
    workflowJobs(read('.github/workflows/desktop-packages.yml')).get(
      'smoke-macos',
    ) ?? '',
  );
  const step = (name: string) => {
    const found = smoke.find((text) => stepName(text) === name);
    assert.ok(found, name);
    return found;
  };
  const image = 'package/gyblos-desktop-darwin-arm64.dmg';
  const volume = '"$RUNNER_TEMP/volume"';
  assert.deepEqual(runCommands(step('Mount the disk image')), [
    `hdiutil attach -nobrowse -readonly -mountpoint ${volume} ${image}`,
    `[ "$(readlink ${volume}/Applications)" = /Applications ]`,
  ]);
  const check = step('Check the disk image signature');
  assert.match(check, /^ {8}if: env\.SIGNING == 'true'$/m);
  assert.deepEqual(runCommands(check), [
    `codesign --verify --strict ${image}`,
    `spctl --assess --type open --context context:primary-signature ${image}`,
    `xcrun stapler validate ${image}`,
    `codesign --verify --deep --strict ${volume}/Gyblos.app`,
    `spctl --assess --type execute ${volume}/Gyblos.app`,
    `xcrun stapler validate ${volume}/Gyblos.app`,
  ]);
  assert.deepEqual(runCommands(step('Smoke the disk image')), [
    `perl -e 'alarm 120; exec @ARGV' ${volume}/Gyblos.app/Contents/MacOS/gyblos-desktop --smoke`,
  ]);
  const detach = step('Unmount the disk image');
  assert.match(step('Mount the disk image'), /^ {8}id: mount$/m);
  assert.match(
    detach,
    /^ {8}if: always\(\) && steps\.mount\.outcome == 'success'$/m,
  );
  assert.deepEqual(runCommands(detach), [
    `hdiutil detach ${volume} || { sleep 5; hdiutil detach -force ${volume}; }`,
  ]);
  assert.deepEqual(smoke.map(stepName).slice(-4), [
    'Mount the disk image',
    'Check the disk image signature',
    'Smoke the disk image',
    'Unmount the disk image',
  ]);
});
