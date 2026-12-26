import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { buildPreview } from './build';
import { render } from './preview-render';

let probeBuild: Promise<{ root: string; output: string }> | undefined;
let probeCount = 0;
test.after(async () => {
  const build = await probeBuild;
  if (build)
    await rm(build.root, { recursive: true, force: true, maxRetries: 5 });
});
async function previewProbe(
  probeName: string,
  invoke: string,
  search: string,
  width: number,
) {
  probeBuild ??= mkdtemp(join(tmpdir(), 'gyblos-preview-probe-')).then(
    async (root) => ({ root, output: await buildPreview(join(root, 'dist')) }),
  );
  const { root, output } = await probeBuild;
  const id = String(++probeCount);
  const probe = await readFile(new URL(probeName, import.meta.url), 'utf8');
  await writeFile(
    join(output, 'probe-' + id + '.mjs'),
    stripTypeScriptTypes(probe) +
      '\n' +
      invoke +
      '.catch((error) => {document.documentElement.dataset.layoutPassed = error.message;});',
  );
  const html = await readFile(join(output, 'index.html'), 'utf8');
  const entry = join(output, 'probe-' + id + '.html');
  await writeFile(
    entry,
    html.replace(
      '<script type="module"',
      '<script type="module" src="./probe-' +
        id +
        '.mjs"></script><script type="module"',
    ),
  );
  const url = pathToFileURL(entry);
  url.search = search;
  return /data-layout-passed="([^"]+)"/.exec(
    await render(join(root, 'browser-' + id), url, width),
  )?.[1];
}

for (const platform of ['darwin', 'linux', 'web'])
  for (const width of [1280, 900])
    for (const theme of ['dark', 'light'])
      void test(`the ${platform} title bar keeps history buttons clear of the rail at ${width} px in ${theme}`, async () => {
        assert.equal(
          await previewProbe(
            'check-window-chrome.ts',
            `checkWindowChrome('${platform}')`,
            'screen=chat&theme=' + theme,
            width,
          ),
          platform,
        );
      });

void test('the darwin full-screen title bar aligns history buttons with the sidebar content', async () => {
  assert.equal(
    await previewProbe(
      'check-window-chrome.ts',
      "checkWindowChrome('darwin', true)",
      'screen=chat',
      1280,
    ),
    'darwin',
  );
});

void test('a dialog opens with focus on its title and no close-button tooltip', async () => {
  assert.equal(
    await previewProbe(
      'check-window-chrome.ts',
      'checkDialogFocus()',
      'screen=settings&review=buttons',
      1280,
    ),
    'focused',
  );
});
