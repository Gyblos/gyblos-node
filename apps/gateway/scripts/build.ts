import { cp, mkdir } from 'node:fs/promises';

import { build } from 'esbuild';

const site = 'dist/site';
await mkdir(site, { recursive: true });
await cp('public', site, { recursive: true });
await build({
  entryPoints: ['src/web/main.tsx'],
  outfile: site + '/app.js',
  bundle: true,
  external: ['/*.woff2'],
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  minify: true,
  legalComments: 'external',
  define: { 'process.env.NODE_ENV': '"production"' },
});
