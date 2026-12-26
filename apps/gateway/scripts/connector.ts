import { copyFile, cp, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { build } from 'esbuild';

const out = 'dist/connector';
const native = '@number0/iroh';
const platform =
  process.platform === 'darwin'
    ? native + '-darwin-' + process.arch
    : native + '-linux-' + process.arch + '-gnu';
const buyer = createRequire(import.meta.resolve('@gyblos/buyer/free-startup'));
const load = createRequire(buyer.resolve(native));
const root = dirname(buyer.resolve(native));
const packagePath = join(out, 'node_modules', native);
await mkdir(packagePath, { recursive: true });
for (const file of ['package.json', 'index.js', 'README.md'])
  await copyFile(join(root, file), join(packagePath, file));
await cp(dirname(load.resolve(platform)), join(out, 'node_modules', platform), {
  recursive: true,
});
await build({
  entryPoints: ['src/host/main.ts'],
  outfile: join(out, 'main.cjs'),
  bundle: true,
  format: 'cjs',
  banner: { js: 'const connectorMain = require.main === module;' },
  define: { 'import.meta.main': 'connectorMain' },
  platform: 'node',
  target: 'node24',
  external: [native],
  legalComments: 'external',
});
