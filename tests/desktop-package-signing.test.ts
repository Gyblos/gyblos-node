import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { macSigning, windowsSigning } from '@gyblos/desktop/package-signing';
import { WINDOWS } from '@gyblos/runtime/private-mode';

import { syntheticDesktopPackaging } from './support/desktop-packaging';
import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const run = promisify(execFile);
const DESKTOP = join(REPOSITORY_ROOT, 'apps/desktop');
const MAC = {
  GYBLOS_MACOS_SIGN_IDENTITY:
    'Developer ID Application: Synthetic (TEAM000000)',
  GYBLOS_MACOS_NOTARY_KEY: '/synthetic/AuthKey.p8',
  GYBLOS_MACOS_NOTARY_KEY_ID: 'SYNTHETIC0',
  GYBLOS_MACOS_NOTARY_ISSUER: '00000000-0000-0000-0000-000000000000',
};
const WINDOWS_SIGNER = {
  GYBLOS_WINDOWS_SIGN_STORETYPE: 'TRUSTEDSIGNING',
  GYBLOS_WINDOWS_SIGN_KEYSTORE: 'synthetic.codesigning.azure.net',
  GYBLOS_WINDOWS_SIGN_ALIAS: 'synthetic-account/synthetic-profile',
};

void test('macOS signing is off without settings and refuses a partial configuration', () => {
  assert.equal(macSigning({}, DESKTOP), undefined);
  assert.equal(
    macSigning({ GYBLOS_MACOS_SIGN_IDENTITY: '' }, DESKTOP),
    undefined,
  );
  assert.throws(
    () =>
      macSigning(
        { GYBLOS_MACOS_SIGN_IDENTITY: MAC.GYBLOS_MACOS_SIGN_IDENTITY },
        DESKTOP,
      ),
    /GYBLOS_MACOS_NOTARY_KEY, GYBLOS_MACOS_NOTARY_KEY_ID, GYBLOS_MACOS_NOTARY_ISSUER/,
  );
});

void test('macOS signing uses the hardened runtime, JIT only and notarization by API key', async () => {
  const signing = macSigning(MAC, DESKTOP);
  assert.ok(signing);
  assert.equal(signing.osxSign.identity, MAC.GYBLOS_MACOS_SIGN_IDENTITY);
  const options = signing.osxSign.optionsForFile();
  assert.equal(options.hardenedRuntime, true);
  const entitlements = await readFile(options.entitlements, 'utf8');
  assert.deepEqual(
    [...entitlements.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1]),
    ['com.apple.security.cs.allow-jit'],
  );
  assert.deepEqual(signing.osxNotarize, {
    appleApiKey: MAC.GYBLOS_MACOS_NOTARY_KEY,
    appleApiKeyId: MAC.GYBLOS_MACOS_NOTARY_KEY_ID,
    appleApiIssuer: MAC.GYBLOS_MACOS_NOTARY_ISSUER,
  });
});

void test('Windows signing is off without settings and refuses a partial configuration', () => {
  assert.equal(windowsSigning({}), undefined);
  assert.throws(
    () =>
      windowsSigning({
        GYBLOS_WINDOWS_SIGN_STORETYPE:
          WINDOWS_SIGNER.GYBLOS_WINDOWS_SIGN_STORETYPE,
      }),
    /GYBLOS_WINDOWS_SIGN_KEYSTORE, GYBLOS_WINDOWS_SIGN_ALIAS/,
  );
});

void test(
  'packaging never signs; the signing step signs the packaged executable without loading the packager, and its archives, copy and checksums hold the signed bytes',
  { skip: WINDOWS },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-signing-'));
    try {
      const fixture = await syntheticDesktopPackaging(root);
      const bin = join(root, 'bin');
      const log = join(root, 'jsign.log');
      await mkdir(bin);
      const jsign = join(bin, 'jsign');
      await writeFile(
        jsign,
        `#!/bin/sh\nprintf '%s\\n' "$@" >> '${log}'\nfor file; do :; done\nprintf 'synthetic-signature' >> "$file"\n`,
      );
      await chmod(jsign, 0o755);
      const signer = {
        ...WINDOWS_SIGNER,
        GYBLOS_WINDOWS_SIGN_STOREPASS: 'synthetic-token',
        PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      };
      await fixture.build(signer);
      await assert.rejects(readFile(log, 'utf8'), { code: 'ENOENT' });
      await rm(fixture.packagerLoaded);
      await fixture.sign(signer);
      const args = (await readFile(log, 'utf8')).trim().split('\n');
      assert.deepEqual(args.slice(0, -1), [
        '--storetype',
        WINDOWS_SIGNER.GYBLOS_WINDOWS_SIGN_STORETYPE,
        '--keystore',
        WINDOWS_SIGNER.GYBLOS_WINDOWS_SIGN_KEYSTORE,
        '--alias',
        WINDOWS_SIGNER.GYBLOS_WINDOWS_SIGN_ALIAS,
        '--storepass',
        'env:GYBLOS_WINDOWS_SIGN_STOREPASS',
        '--tsmode',
        'RFC3161',
      ]);
      assert.match(args.at(-1) ?? '', /gyblos-desktop\.exe$/);
      assert.ok(!args.some((arg) => arg.includes('synthetic-token')));
      await fixture.archiveOnly();
      await assert.rejects(readFile(fixture.packagerLoaded), {
        code: 'ENOENT',
      });
      for (const archive of [
        fixture.archive,
        join(root, 'dist/release/gyblos-desktop-win32-x64.zip'),
      ]) {
        const executable = await run('unzip', [
          '-p',
          archive,
          'gyblos-desktop-win32-x64/gyblos-desktop.exe',
        ]);
        assert.equal(
          executable.stdout,
          'synthetic-executablesynthetic-signature',
        );
        const digest = createHash('sha256')
          .update(await readFile(archive))
          .digest('hex');
        assert.equal(
          await readFile(`${archive}.sha256`, 'utf8'),
          `${digest}  ${basename(archive)}\n`,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

void test(
  'macOS signing passes the packager options to osx-sign and notarize, then checks the seal, Gatekeeper and the staple',
  { skip: WINDOWS },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-mac-signing-'));
    try {
      const fixture = await syntheticDesktopPackaging(root);
      const bin = join(root, 'bin');
      await mkdir(bin);
      for (const tool of ['codesign', 'spctl', 'xcrun']) {
        await writeFile(
          join(bin, tool),
          `#!/bin/sh\nprintf '${tool} %s\\n' "$*" >> '${fixture.signingLog}'\n`,
        );
        await chmod(join(bin, tool), 0o755);
      }
      await fixture.signMac({
        ...MAC,
        PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      });
      const real = await realpath(root);
      const app = join(real, 'dist/packages/Gyblos-darwin-arm64/Gyblos.app');
      const lines = (await readFile(fixture.signingLog, 'utf8'))
        .trim()
        .split('\n');
      const record = (prefix: string): unknown =>
        JSON.parse(lines.shift()?.slice(prefix.length) ?? '');
      assert.deepEqual(record('sign '), {
        identity: MAC.GYBLOS_MACOS_SIGN_IDENTITY,
        optionsForFile: {
          hardenedRuntime: true,
          entitlements: join(real, 'resources/entitlements.mac.plist'),
        },
        app,
        platform: 'darwin',
        version: '45.0.0',
      });
      assert.deepEqual(record('notarize '), {
        appPath: app,
        appleApiKey: MAC.GYBLOS_MACOS_NOTARY_KEY,
        appleApiKeyId: MAC.GYBLOS_MACOS_NOTARY_KEY_ID,
        appleApiIssuer: MAC.GYBLOS_MACOS_NOTARY_ISSUER,
      });
      assert.deepEqual(lines, [
        `codesign --verify --deep --strict ${app}`,
        `spctl --assess --type execute ${app}`,
        `xcrun stapler validate ${app}`,
      ]);
      await assert.rejects(readFile(fixture.packagerLoaded), {
        code: 'ENOENT',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
