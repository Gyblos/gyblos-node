// Verifies the published brand surface and local font delivery, independently of the React layout.
// Only public static export and checked-in kit checksums are read; no browser or external service.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

const ROOT = join(import.meta.dirname, '..');
const OUTPUT = join(ROOT, 'out');

async function files(directory: string): Promise<string[]> {
  const nested = await Promise.all(
    (await readdir(directory, { withFileTypes: true })).map((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? files(path) : [path];
    }),
  );
  return nested.flat();
}

void test('docs brand: supplied artwork and font files match the kit checksums', async () => {
  const manifest: unknown = JSON.parse(
    await readFile(join(ROOT, 'brand-assets.json'), 'utf8'),
  );
  assert.ok(
    manifest &&
      typeof manifest === 'object' &&
      'version' in manifest &&
      'files' in manifest,
  );
  assert.ok(Array.isArray(manifest.files));
  for (const asset of manifest.files) {
    assert.ok(
      asset &&
        typeof asset === 'object' &&
        'file' in asset &&
        'sha256' in asset,
    );
    assert.equal(typeof asset.file, 'string');
    assert.ok(
      /^(?:app\/brand\/|public\/)/.test(asset.file) &&
        !asset.file.includes('..'),
    );
    const bytes = await readFile(join(ROOT, asset.file));
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      asset.sha256,
      asset.file,
    );
  }
});

void test('docs brand: compiled styles deliver both typefaces with local font bytes', async () => {
  const exported = await files(OUTPUT);
  const styles = await Promise.all(
    exported
      .filter((path) => path.endsWith('.css'))
      .map((path) => readFile(path, 'utf8')),
  );
  const css = styles.join('\n');
  assert.match(css, /font-family:["']?Instrument Sans/);
  assert.match(css, /font-family:["']?JetBrains Mono/);
  assert.doesNotMatch(
    css,
    /fonts\.(?:googleapis|gstatic)\.com|font-family:["']?Geist(?:[;"']| Mono)/,
  );
  const fonts = exported.filter((path) => /\.(?:ttf|woff2)$/.test(path));
  assert.ok(fonts.length >= 5, 'all five supplied font weights must ship');
  const hashes = await Promise.all(
    fonts.map(async (path) =>
      createHash('sha256')
        .update(await readFile(path))
        .digest('hex'),
    ),
  );
  for (const source of [
    'InstrumentSans-Regular.ttf',
    'InstrumentSans-Medium.ttf',
    'InstrumentSans-Semibold.ttf',
    'JetBrainsMono-Regular.woff2',
    'JetBrainsMono-Medium.woff2',
  ]) {
    const expected = createHash('sha256')
      .update(await readFile(join(ROOT, 'app/brand', source)))
      .digest('hex');
    assert.ok(
      hashes.includes(expected),
      `${source}: missing or modified served font`,
    );
  }
});
