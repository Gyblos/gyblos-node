import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

interface PlistModule {
  parse?: (text: string) => unknown;
  build?: (value: unknown) => string;
  default?: {
    parse?: (text: string) => unknown;
    build?: (value: unknown) => string;
  };
}

function packageDirectory(entry: string) {
  let directory = dirname(entry);
  while (!existsSync(join(directory, 'package.json'))) {
    const parent = dirname(directory);
    assert.notEqual(parent, directory);
    directory = parent;
  }
  return directory;
}

void test('desktop packaging resolves patched plist with the compatibility default export', async () => {
  const desktopRequire = createRequire(join(ROOT, 'apps/desktop/package.json'));
  const packagerRequire = createRequire(
    desktopRequire.resolve('@electron/packager'),
  );
  const plistEntry = packagerRequire.resolve('plist');
  const directory = packageDirectory(plistEntry);
  const manifest: unknown = JSON.parse(
    readFileSync(join(directory, 'package.json'), 'utf8'),
  );
  assert.equal(
    typeof manifest === 'object' &&
      manifest !== null &&
      'version' in manifest &&
      manifest.version,
    '5.0.1',
  );

  const plist = (await import(pathToFileURL(plistEntry).href)) as PlistModule;
  assert.equal(typeof plist.parse, 'function');
  assert.equal(typeof plist.build, 'function');
  assert.equal(plist.default?.parse, plist.parse);
  assert.equal(plist.default?.build, plist.build);

  const parsed = plist.default?.parse?.(
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>Name</key><string>Gyblos</string><key>Enabled</key><true/></dict></plist>',
  );
  assert.deepEqual(parsed, { Name: 'Gyblos', Enabled: true });
  assert.equal(
    plist.default?.build?.(parsed).includes('<key>Name</key>'),
    true,
  );

  const workspace = readFileSync(join(ROOT, 'pnpm-workspace.yaml'), 'utf8');
  assert.match(workspace, /'plist@<5\.0\.1': 5\.0\.1/);
  assert.match(workspace, /'plist@5\.0\.1': patches\/plist@5\.0\.1\.patch/);
});
