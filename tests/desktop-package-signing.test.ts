import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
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

import {
  fakeMacTools,
  syntheticDesktopPackaging,
} from './support/desktop-packaging';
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
  'macOS signing passes the packager options to osx-sign and notarize, checks the seal, Gatekeeper and the staple, then signs, notarizes and checks a disk image of the app',
  { skip: WINDOWS },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-mac-signing-'));
    try {
      const fixture = await syntheticDesktopPackaging(root);
      const bin = join(root, 'bin');
      await fakeMacTools(bin, fixture.signingLog);
      const real = await realpath(root);
      const app = join(real, 'dist/packages/Gyblos-darwin-arm64/Gyblos.app');
      await mkdir(join(app, 'Contents'), { recursive: true });
      await fixture.signMac({
        ...MAC,
        PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      });
      assert.deepEqual((await readdir(join(real, 'dist/packages'))).sort(), [
        'Gyblos-darwin-arm64',
        'Gyblos-darwin-arm64.dmg',
      ]);
      const image = join(real, 'dist/packages/Gyblos-darwin-arm64.dmg');
      const partial = join(
        real,
        'dist/packages/Gyblos-darwin-arm64.partial.dmg',
      );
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
      assert.deepEqual(lines.splice(0, 3), [
        `codesign --verify --deep --strict ${app}`,
        `spctl --assess --type execute ${app}`,
        `xcrun stapler validate ${app}`,
      ]);
      assert.match(
        lines.shift() ?? '',
        /^ditto .*\/Gyblos\.app .*\/Gyblos\.app$/,
      );
      assert.match(
        lines.shift() ?? '',
        /^hdiutil create -volname Gyblos -srcfolder \S+ -fs HFS\+ -format UDZO -ov -quiet \S+\/\.dmg-\w+\/image\.dmg$/,
      );
      assert.equal(
        lines.shift(),
        `codesign --sign ${MAC.GYBLOS_MACOS_SIGN_IDENTITY} --timestamp ${partial}`,
      );
      assert.deepEqual(record('notarize '), {
        appPath: partial,
        appleApiKey: MAC.GYBLOS_MACOS_NOTARY_KEY,
        appleApiKeyId: MAC.GYBLOS_MACOS_NOTARY_KEY_ID,
        appleApiIssuer: MAC.GYBLOS_MACOS_NOTARY_ISSUER,
      });
      assert.deepEqual(lines, [
        `codesign --verify --strict ${partial}`,
        `spctl --assess --type open --context context:primary-signature ${partial}`,
        `xcrun stapler validate ${partial}`,
      ]);
      assert.deepEqual((await readFile(image, 'utf8')).split('\n'), [
        '.',
        './Applications',
        './Gyblos.app',
        './Gyblos.app/Contents',
        '/Applications',
        '',
      ]);
      await assert.rejects(readFile(fixture.packagerLoaded), {
        code: 'ENOENT',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

void test(
  'a macOS signing run that fails after building the disk image leaves no image for the archive step to release',
  { skip: WINDOWS },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-mac-image-'));
    try {
      const fixture = await syntheticDesktopPackaging(root);
      const bin = join(root, 'bin');
      await fakeMacTools(bin, fixture.signingLog);
      await writeFile(
        join(bin, 'spctl'),
        `#!/bin/sh\ncase "$*" in *'--type open'*) exit 1 ;; esac\n`,
      );
      await mkdir(
        join(root, 'dist/packages/Gyblos-darwin-arm64/Gyblos.app/Contents'),
        { recursive: true },
      );
      await writeFile(
        join(root, 'dist/packages/Gyblos-darwin-arm64.dmg'),
        'earlier-signed-image',
      );
      await assert.rejects(
        fixture.signMac({
          ...MAC,
          PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
        }),
      );
      assert.match(
        await readFile(fixture.signingLog, 'utf8'),
        /^hdiutil create /m,
      );
      assert.deepEqual((await readdir(join(root, 'dist/packages'))).sort(), [
        'Gyblos-darwin-arm64',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
