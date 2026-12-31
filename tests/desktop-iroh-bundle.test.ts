import assert from 'node:assert/strict';
import { mkdtempDisposable, symlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { DESKTOP_CJS_DEFINE } from '@gyblos/desktop/package-constants';

import { NATIVE_CAPABILITY } from './support/native-runtime';

void test(
  'the desktop CommonJS buyer resolves Iroh from its packaged directory when a peer is selected',
  { skip: NATIVE_CAPABILITY.bindingSkip },
  async () => {
    await using home = await mkdtempDisposable(join(tmpdir(), 'desktop-iroh-'));
    const modules = fileURLToPath(
      new URL('../apps/desktop/node_modules', import.meta.url),
    );
    await symlink(modules, join(home.path, 'node_modules'), 'junction');
    const outfile = join(home.path, 'peer.cjs');
    await build({
      entryPoints: [
        fileURLToPath(import.meta.resolve('@gyblos/transport-iroh/endpoint')),
      ],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      define: DESKTOP_CJS_DEFINE,
      external: ['@number0/iroh'],
      outfile,
    });
    const { SecretKey } = await import('@number0/iroh');
    const node = SecretKey.generate().public().toString();
    const peer: typeof import('@gyblos/transport-iroh/endpoint') =
      createRequire(import.meta.url)(outfile);
    const address = peer.irohAddress(node, null, []);
    assert.equal(address.id().toString(), node);
  },
);
