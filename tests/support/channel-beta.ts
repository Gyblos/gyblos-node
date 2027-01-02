import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

import { build } from 'esbuild';

import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import {
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { verifyOfferV2 } from '@gyblos/protocol/offer-v2';

export const current = {
  createBuyerBatchSession,
  startSellerSessionHost,
  serveSellerTransport,
  createBatchBuyer,
  createBatchSeller,
  inspectBatchSession,
  verifyOfferV2,
};

function checkExports<T extends object>(
  value: unknown,
  expected: T,
): asserts value is T {
  assert.ok(value && typeof value === 'object');
  for (const name of Object.keys(expected))
    assert.equal(typeof Reflect.get(value, name), 'function', name);
}

const revisions = {
  beta22: 'c5cd00ca09ced5c73b1ce54f357cb0ee588f6d39',
  beta21: '18d19e05e4e56319cb775ca4d3bf9fa6c7f0031a',
  beta19: '8a18126d55b12387f359217a7f4db89cd750b5f1',
  window32: 'c9ce6f7440d7c6adb96fe537ac313694bd3ba066',
} as const;

export function pinnedPeer(version: keyof typeof revisions) {
  return sourcePeer(version, current, '');
}

export async function sourcePeer<T extends object>(
  version: keyof typeof revisions,
  expected: T,
  extra: string,
) {
  const revision = revisions[version];
  const root = await realpath(
    await mkdtemp(join(tmpdir(), 'gyb-channel-beta-')),
  );
  try {
    const archive = execFileSync(
      'git',
      ['archive', '--format=tar', revision, 'packages'],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    execFileSync('tar', ['-xf', '-', '-C', root], { input: archive });
    const modules = join(root, 'node_modules');
    await mkdir(join(modules, '@gyblos'), { recursive: true });
    for (const name of await readdir(join(root, 'packages')))
      await symlink(
        join(root, 'packages', name),
        name === 'x402-upto-metered'
          ? join(modules, name)
          : join(modules, '@gyblos', name),
        'junction',
      );
    const outfile = join(root, 'peers.mjs');
    await build({
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node24',
      outfile,
      stdin: {
        resolveDir: root,
        contents: `
          export { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
          export { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
          export { serveSellerTransport } from '@gyblos/node/seller-transport';
          export { createBatchBuyer, createBatchSeller, inspectBatchSession } from '@gyblos/payments-upto/batch-session';
          ${extra}
          export { verifyOfferV2 } from '@gyblos/protocol/offer-v2';
        `,
      },
      plugins: [
        {
          name: 'installed-sdk',
          setup(builder) {
            builder.onResolve({ filter: /^[a-z@]/ }, ({ path, importer }) => {
              if (
                path.startsWith('@gyblos/') ||
                path.startsWith('x402-upto-metered')
              )
                return;
              try {
                return { path: import.meta.resolve(path), external: true };
              } catch {
                const local = createRequire(
                  join(process.cwd(), relative(root, importer)),
                );
                return {
                  path: pathToFileURL(local.resolve(path)).href,
                  external: true,
                };
              }
            });
          },
        },
      ],
    });
    const peers: unknown = await import(pathToFileURL(outfile).href);
    checkExports(peers, expected);
    return peers;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
