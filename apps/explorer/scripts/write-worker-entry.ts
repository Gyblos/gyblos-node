// Writes the explorer Worker's entry (wrangler.jsonc `main`) next to the OpenNext build: OpenNext's
// handler serves the page and scheduled.ts runs the scheduled discovery read. Generated output, not
// committed (.open-next is ignored); run after `opennextjs-cloudflare build`.
import { access, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const openNext = resolve(root, '.open-next/worker.js');
await access(openNext);
const built = await readdir(resolve(root, '.open-next/assets/_next/static'), {
  recursive: true,
});
const stylesheets = built.filter((file) => file.endsWith('.css'));
const [stylesheet] = stylesheets;
if (!stylesheet || stylesheets.length > 1)
  throw new Error(
    `styles.ts answers with the one stylesheet of the build, which has ${stylesheets.length}`,
  );
await writeFile(
  resolve(root, '.open-next/explorer-worker.js'),
  [
    "import openNext from './worker.js';",
    "import { scheduled } from '../scheduled.ts';",
    "import { withStyles } from '../styles.ts';",
    '',
    `const fetch = withStyles(openNext.fetch, ${JSON.stringify(`/_next/static/${stylesheet}`)});`,
    '',
    'export default { fetch, scheduled };',
    '',
  ].join('\n'),
);
