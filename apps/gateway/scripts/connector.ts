import { copyFile, cp, mkdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';

import { build } from 'esbuild';

const out = 'dist/connector';
const native = '@number0/iroh';
const platform =
  process.platform === 'darwin'
    ? native + '-darwin-' + process.arch
    : native + '-linux-' + process.arch + '-gnu';
function installedIroh() {
  const buyer = createRequire(
    import.meta.resolve('@gyblos/buyer/free-startup'),
  );
  try {
    const loader = buyer.resolve(native);
    const binding = createRequire(loader).resolve(platform);
    return { root: dirname(loader), binding: dirname(binding) };
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === 'MODULE_NOT_FOUND'
    )
      return undefined;
    throw error;
  }
}

const { values } = parseArgs({
  options: { 'without-iroh': { type: 'boolean' } },
});
const iroh = values['without-iroh'] ? undefined : installedIroh();
const packagePath = join(out, 'node_modules', native);
const bindingPath = join(out, 'node_modules', platform);
for (const path of [packagePath, bindingPath])
  await rm(path, { force: true, recursive: true });
if (iroh) {
  await mkdir(packagePath, { recursive: true });
  for (const file of ['package.json', 'index.js', 'README.md'])
    await copyFile(join(iroh.root, file), join(packagePath, file));
  await cp(iroh.binding, bindingPath, { recursive: true });
}
await build({
  entryPoints: ['src/host/main.ts'],
  outfile: join(out, 'main.cjs'),
  bundle: true,
  format: 'cjs',
  banner: {
    js: 'const connectorMain = require.main === module; const connectorUrl = require("node:url").pathToFileURL(__filename).href;',
  },
  define: {
    'import.meta.main': 'connectorMain',
    'import.meta.url': 'connectorUrl',
  },
  platform: 'node',
  target: 'node24',
  external: [native],
  legalComments: 'external',
});
