import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { buildPreview } from '../../lab/tools/desktop-preview/build';
import { captureScreens } from '../../lab/tools/desktop-preview/screenshots';

const chrome = process.env.CHROME_BIN || 'google-chrome';
function chromeAvailable() {
  try {
    execFileSync(chrome, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

let temporary = '';
let dist = '';
const available = chromeAvailable();
before(async () => {
  if (!available) return;
  temporary = await mkdtemp(
    resolve(await realpath(tmpdir()), 'gyblos-screenshot-test-'),
  );
  dist = await buildPreview(resolve(temporary, 'dist'));
});
after(async () => {
  if (temporary) await rm(temporary, { recursive: true, force: true });
});

function pngSize(bytes: Buffer) {
  assert.equal(bytes.subarray(1, 4).toString('ascii'), 'PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

void test(
  'the screenshot command captures one screen in both themes and both viewports',
  { skip: available ? false : 'Chrome is unavailable', timeout: 180_000 },
  async () => {
    const out = resolve(temporary, 'shots');
    const files = await captureScreens({
      out,
      dist,
      build: false,
      screens: ['chat'],
    });
    assert.equal(files.length, 4);
    const wide = pngSize(await readFile(resolve(out, 'chat-wide-dark.png')));
    assert.deepEqual(wide, { width: 1440, height: 900 });
    const narrow = pngSize(
      await readFile(resolve(out, 'chat-narrow-light.png')),
    );
    assert.deepEqual(narrow, { width: 720, height: 900 });
    const dark = await readFile(resolve(out, 'chat-wide-dark.png'));
    const light = await readFile(resolve(out, 'chat-wide-light.png'));
    assert.notDeepEqual(dark, light, 'themes must render differently');
  },
);
