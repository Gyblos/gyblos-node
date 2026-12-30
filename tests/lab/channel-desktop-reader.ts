import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtempDisposable, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, sep } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { readBuyerConfig } from '../support/buyer-config';
import { answers, role } from '../support/buyer-init';
import {
  candidate,
  createPool,
  digest,
  releasedPoolWriter,
} from '../support/channel-release-pool';

const sandbox = [
  '(version 1)(allow default)(deny network*)',
  '(deny file-read-data (subpath "/Users") (regex #"/[.]local(/|$)"))',
  '(deny file-write*)',
  '(allow file-write* (subpath (param "WORK")) (literal "/dev/null"))',
].join('');
const resources = new AsyncDisposableStack();
after(() => resources.disposeAsync());
let prior: string;
let next: string;
let electron: string;
let main: string;
let released: typeof candidate;

async function application(path: string | undefined) {
  assert.ok(path && isAbsolute(path) && !path.split(sep).includes('.local'));
  const root = await realpath(path);
  assert.ok(root.startsWith('/private/tmp/') && root.endsWith('/Gyblos.app'));
  const signature = spawnSync('/usr/bin/codesign', [
    '--verify',
    '--deep',
    '--strict',
    root,
  ]);
  assert.equal(signature.status, 0, 'Invalid application signature');
  return root;
}

before(async () => {
  assert.equal(process.platform, 'darwin');
  prior = await application(process.env.GYBLOS_LAB_BETA21_DESKTOP);
  next = await application(process.env.GYBLOS_LAB_CANDIDATE_DESKTOP);
  assert.notEqual(prior, next);
  released = await releasedPoolWriter();
  const buildHome = resources.use(
    await mkdtempDisposable(join(tmpdir(), 'gyb-electron-')),
  );
  const require = createRequire(
    new URL('../../apps/desktop/package.json', import.meta.url),
  );
  electron = await realpath(
    join(
      dirname(require.resolve('electron/package.json')),
      'dist/Electron.app/Contents/MacOS/Electron',
    ),
  );
  main = join(buildHome.path, 'main.cjs');
  await build({
    entryPoints: [
      fileURLToPath(
        new URL('../support/desktop-release-main.ts', import.meta.url),
      ),
    ],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    external: ['electron'],
    outfile: main,
  });
});

for (const writer of ['beta21', 'candidate'] as const)
  for (const state of ['empty', 'open', 'uncertain'] as const)
    void test(
      'packaged Desktop utilities restart across ' +
        writer +
        ' ' +
        state +
        ' channels',
      async () => {
        await using run = await mkdtempDisposable(
          join(tmpdir(), 'desktop-release-'),
        );
        const area = await realpath(run.path);
        const home = join(area, 'buyer');
        const user = join(area, 'profile');
        const environment = { GYBLOS_HOME: home };
        await mkdir(user, { mode: 0o700 });
        await initializeBuyer(
          { ...answers(), maxUsdc: '0.01' },
          { environment, prepareRole: async () => role() },
        );
        if (state !== 'empty')
          await createPool(
            writer === 'beta21' ? released : candidate,
            home,
            state === 'uncertain',
            '1000000',
          );
        const before = state === 'empty' ? undefined : await digest(home);
        const result = spawnSync(
          '/usr/bin/sandbox-exec',
          [
            '-D',
            'WORK=' + area,
            '-p',
            sandbox,
            electron,
            main,
            prior,
            next,
            writer,
            state,
          ],
          {
            timeout: 120000,
            cwd: area,
            env: {
              HOME: user,
              CFFIXED_USER_HOME: user,
              TMPDIR: area,
              GYBLOS_HOME: home,
              GYBLOS_LAB_HOME: join(area, 'lab'),
              PATH: '/usr/bin:/bin',
            },
          },
        );
        assert.equal(result.status, 0, 'Packaged utility transition failed');
        const file = rolePathIn(
          environment,
          P2P_ROLES.BUYER,
          ROLE_FILES.buyerConfig,
        );
        const config = parseBuyerSelectionConfig(await readBuyerConfig(file));
        assert.equal(
          config.session?.depositAtomic,
          state === 'empty' ? '10000' : '1000000',
        );
        if (before) assert.equal(await digest(home), before);
      },
    );
