import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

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
    /publish:\n(?: {4}.*\n)*? {4}needs: \[macos, linux, windows\]\n/,
  );
  assert.match(
    desktop,
    /perl -e 'alarm 120; exec @ARGV' \.\/Gyblos\.app\/Contents\/MacOS\/gyblos-desktop --smoke/,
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
  assert.equal(gates[2], '${{ needs.linux.outputs.signed }}');
  for (const line of desktop
    .split('\n')
    .filter((text) => /secrets\.(?!GITHUB_TOKEN)/.test(text)))
    assert.match(
      line,
      /env\.SIGNING == 'true' && secrets\.|SIGNING: \$\{\{ github\.event_name != 'pull_request' && \((secrets|vars)\.|^ {10}(MACOS|APPLE)_[A-Z_]+: \$\{\{ secrets\./,
    );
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
