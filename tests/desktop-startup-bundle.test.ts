import assert from 'node:assert/strict';
import test from 'node:test';

import { build } from 'vite';

void test('startup splash excludes buyer and compatibility modules from its initial bundle', async () => {
  const result = await build({
    root: 'apps/desktop',
    configFile: false,
    envFile: false,
    base: './',
    logLevel: 'silent',
    esbuild: { jsx: 'automatic' },
    build: { write: false },
  });
  assert.ok('output' in result);
  const chunks = result.output.filter((item) => item.type === 'chunk');
  const entry = chunks.find((chunk) => chunk.isEntry);
  assert.ok(entry);
  const seen = new Set<string>();
  function walk(file: string) {
    if (seen.has(file)) return;
    seen.add(file);
    const chunk = chunks.find((item) => item.fileName === file);
    assert.ok(chunk);
    for (const dependency of chunk.imports) walk(dependency);
  }
  walk(entry.fileName);
  const eager = chunks
    .filter((chunk) => seen.has(chunk.fileName))
    .flatMap((chunk) => chunk.moduleIds);
  assert.ok(eager.some((id) => id.endsWith('/StartupSplash.tsx')));
  for (const module of [
    'desktop-app.tsx',
    'compatibility-view.tsx',
    'BuyerWelcome.tsx',
  ]) {
    assert.ok(
      chunks.some((chunk) =>
        chunk.moduleIds.some((id) => id.endsWith('/' + module)),
      ),
      module,
    );
    assert.ok(!eager.some((id) => id.endsWith('/' + module)), module);
  }
  const welcome = chunks.find((chunk) =>
    chunk.moduleIds.some((id) => id.endsWith('/BuyerWelcome.tsx')),
  );
  assert.ok(welcome);
  walk(welcome.fileName);
  assert.ok(
    !chunks.some(
      (chunk) =>
        seen.has(chunk.fileName) &&
        chunk.moduleIds.some((id) => id.endsWith('/desktop-app.tsx')),
    ),
    'sign-in should not require the signed-in workspace',
  );
});
