import { cp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { compile, optimize } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { build } from 'esbuild';

const site = 'dist/site';
await mkdir(site, { recursive: true });
await cp('public', site, { recursive: true });
const from = await realpath('src/web/styles.css');
const compiler = await compile(await readFile(from, 'utf8'), {
  base: dirname(from),
  from,
  onDependency: () => undefined,
});
const scanner = new Scanner({ sources: compiler.sources });
const styles = optimize(compiler.build(scanner.scan()), { minify: true });
await writeFile(site + '/app.css', styles.code);
await rm(site + '/chunks', { recursive: true, force: true });
await build({
  entryPoints: { app: 'src/web/main.tsx' },
  outdir: site,
  splitting: true,
  chunkNames: 'chunks/[name]-[hash]',
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  minify: true,
  legalComments: 'external',
  define: { 'process.env.NODE_ENV': '"production"' },
});
