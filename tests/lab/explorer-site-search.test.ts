import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { UNAVAILABLE } from '@gyblos/explorer/constants';

import { render } from '../../lab/tools/desktop-preview/preview-render';

const explorer = fileURLToPath(
  new URL('../../apps/explorer/', import.meta.url),
);
const probe = fileURLToPath(
  new URL('../support/explorer-site-search-page.ts', import.meta.url),
);

void test('site search only shows links from the current completed request', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-explorer-search-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bundle = await build({
    stdin: {
      contents: [
        "import { act, createElement } from 'react';",
        "import { createRoot } from 'react-dom/client';",
        "import { SiteSearch } from './components/site-search';",
        'import { run } from ' + JSON.stringify(probe) + ';',
        'void run(act, (element) => createRoot(element).render(createElement(SiteSearch)));',
      ].join('\n'),
      resolveDir: explorer,
    },
    bundle: true,
    write: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'fixture-router',
        setup(plugin) {
          plugin.onResolve({ filter: /^next\/navigation$/ }, ({ path }) => ({
            path,
            namespace: 'fixture-router',
          }));
          plugin.onLoad({ filter: /.*/, namespace: 'fixture-router' }, () => ({
            contents: 'export const useRouter = () => ({ push() {} });',
          }));
        },
      },
    ],
  });
  await writeFile(join(root, 'probe.js'), bundle.outputFiles[0]!.contents);
  const file = join(root, 'probe.html');
  await writeFile(
    file,
    '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="./probe.js"></script>',
  );
  const html = await render(join(root, 'browser'), pathToFileURL(file), 1024);
  const report = /id="search-probe"[^>]*>(.*?)<\/script>/s.exec(html)?.[1];
  assert.ok(report, 'the browser probe finished');
  assert.deepEqual(JSON.parse(report), {
    initial: ['/initial'],
    reopened: [],
    fresh: ['/fresh'],
    debouncing: [],
    inFlight: [],
    current: ['/current'],
    late: ['/current'],
    aborted: true,
    empty: 'No match for “empty”',
    unavailable: UNAVAILABLE,
  });
});
