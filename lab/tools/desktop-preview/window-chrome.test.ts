import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { buildPreview } from './build';
import { testPages } from './test-pages';

const WIDE = 1280;
const NARROW = 900;
const pages = { [WIDE]: testPages(WIDE), [NARROW]: testPages(NARROW) };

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
  width: keyof typeof pages,
) {
  probeBuild ??= mkdtemp(join(tmpdir(), 'gyblos-preview-probe-')).then(
    async (root) => ({ root, output: await buildPreview(join(root, 'dist')) }),
  );
  const { output } = await probeBuild;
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
  return /data-layout-passed="([^"]+)"/.exec(await pages[width](url))?.[1];
}

for (const platform of ['darwin', 'linux', 'web'])
  for (const width of [WIDE, NARROW] as const)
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
      WIDE,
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
      WIDE,
    ),
    'focused',
  );
});
