import { readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { render } from './preview-render';

let serial = 0;
export async function probePreview({
  root,
  dist,
  source,
  invoke,
  params,
  width,
  reduceMotion = true,
}: {
  root: string;
  dist: string;
  source: string;
  invoke: string;
  params: Record<string, string>;
  width: number;
  reduceMotion?: boolean;
}) {
  const id = String(++serial);
  await writeFile(
    join(dist, 'probe-' + id + '.mjs'),
    stripTypeScriptTypes(source) +
      '\n' +
      invoke +
      '.catch((error) => { document.documentElement.dataset.layoutPassed = error.message; });',
  );
  const html = await readFile(join(dist, 'index.html'), 'utf8');
  await writeFile(
    join(dist, 'probe-' + id + '.html'),
    html.replace(
      '<script type="module"',
      '<script type="module" src="./probe-' +
        id +
        '.mjs"></script><script type="module"',
    ),
  );
  const url = pathToFileURL(join(dist, 'probe-' + id + '.html'));
  url.search = new URLSearchParams(params).toString();
  const stdout = await render(
    join(root, 'browser-probe-' + id),
    url,
    width,
    reduceMotion,
  );
  return {
    passed: /data-probe-passed="([^"]+)"/.exec(stdout)?.[1],
    error: /data-layout-passed="([^"]+)"/.exec(stdout)?.[1],
  };
}
