import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { buildPreview } from './build';
import { render } from './chrome-dom';
import { PREVIEW_REMOTE, PREVIEW_REMOTE_SETUP } from './constants';

void test('first-use setup shares one remote controller through Open Keys', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-portal-setup-'));
  try {
    const output = await buildPreview(join(root, 'dist'));
    const probe = await readFile(
      new URL('./check-portal-setup.ts', import.meta.url),
      'utf8',
    );
    await writeFile(
      join(output, 'probe.mjs'),
      stripTypeScriptTypes(probe) +
        '\ncheckPortalSetup().catch((error) => {document.documentElement.dataset.layoutPassed = error.message;});',
    );
    const entry = join(output, 'index.html');
    const html = await readFile(entry, 'utf8');
    await writeFile(
      entry,
      html.replace(
        '<script type="module"',
        '<script type="module" src="./probe.mjs"></script><script type="module"',
      ),
    );
    const url = pathToFileURL(entry);
    url.search = new URLSearchParams({
      screen: 'portal',
      mode: 'portal',
      setup: PREVIEW_REMOTE_SETUP.UNSET,
      remote: PREVIEW_REMOTE.OFF,
    }).toString();
    const stdout = await render(root, url, 1280);
    assert.equal(/data-layout-passed="([^"]+)"/.exec(stdout)?.[1], 'verified');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('live-plus-unset portal fixtures keep their controls without offering dead setup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-portal-fixtures-'));
  try {
    const output = await buildPreview(join(root, 'dist'));
    const entry = join(output, 'index.html');
    for (const fixture of [
      { remote: PREVIEW_REMOTE.STARTING, control: 'Cancel' },
      { remote: PREVIEW_REMOTE.ONLINE, control: 'Stop sharing' },
      { remote: PREVIEW_REMOTE.BINARY_MISSING, control: 'Check again' },
    ]) {
      const url = pathToFileURL(entry);
      url.search = new URLSearchParams({
        screen: 'portal',
        mode: 'portal',
        setup: PREVIEW_REMOTE_SETUP.UNSET,
        remote: fixture.remote,
      }).toString();
      const html = await render(root, url, 1280);
      assert.match(html, new RegExp(fixture.control));
      assert.doesNotMatch(html, /portal-setup-url/);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
