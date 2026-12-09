import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { UPDATE } from '@gyblos/node-app/cli-update';
import { remindUpdate } from '@gyblos/node-app/cli-update-reminder';
import { logUpdates } from '@gyblos/node-app/daemon';
import { reminderRole } from '@gyblos/node-app/entry';

const CURRENT = '0.1.0-beta.16';
const LATEST = '0.1.0-beta.17';

async function withHome(use: (home: string) => Promise<void>) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gyblos-remind-'));
  try {
    await use(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const released = (home: string, extra: Record<string, string> = {}) => ({
  GYBLOS_HOME: home,
  GYBLOS_VERSION: CURRENT,
  GYBLOS_PACKAGED: '1',
  ...extra,
});

void test('the reminder covers seller and buyer commands except the daemon, status and update', async () => {
  for (const [args, role] of [
    [['seller', 'register'], 'seller'],
    [['seller', 'rpc', 'set'], 'seller'],
    [['buyer', 'chat'], 'buyer'],
    [['buyer', 'start'], 'buyer'],
    [['seller', 'start'], undefined],
    [['seller', 'status'], undefined],
    [['seller', 'update'], undefined],
    [['buyer', 'update'], undefined],
    [['doctor'], undefined],
    [['--version'], undefined],
  ] as const)
    assert.equal(await reminderRole(args), role, args.join(' '));
});

void test('the reminder asks at most once a day, writes the notice to stderr and honours the opt-out', () =>
  withHome(async (home) => {
    let asked = 0;
    const fetch = async () => {
      asked += 1;
      return new Response(JSON.stringify({ tag_name: `v${LATEST}` }));
    };
    const lines: string[] = [];
    const remind = (env: Record<string, string>, now: number) =>
      remindUpdate(
        'buyer',
        { ...released(home, { GYBLOS_INSTALLED_BY: 'npm' }), ...env },
        home,
        {
          fetch,
          now: () => now,
          platform: 'linux',
          write: (text) => void lines.push(text),
        },
      );
    await remind({}, 1_000);
    await remind({}, 1_000 + UPDATE.checkIntervalMs - 1);
    assert.equal(asked, 1);
    assert.deepEqual(lines, [
      `Update: v${LATEST} is available (this buyer runs v${CURRENT}); run \`gyblos buyer update\`.\n`,
      `Update: v${LATEST} is available (this buyer runs v${CURRENT}); run \`gyblos buyer update\`.\n`,
    ]);
    await remind({}, 1_000 + UPDATE.checkIntervalMs);
    assert.equal(asked, 2);
    lines.length = 0;
    await remind(
      { GYBLOS_UPDATE_CHECK: '0' },
      1_000 + 3 * UPDATE.checkIntervalMs,
    );
    await remind({ GYBLOS_VERSION: '' }, 1_000 + 3 * UPDATE.checkIntervalMs);
    assert.equal(asked, 2);
    assert.deepEqual(lines, []);
  }));

void test('the reminder stays silent when the check fails and never throws', () =>
  withHome(async (home) => {
    const lines: string[] = [];
    await remindUpdate('seller', released(home), home, {
      fetch: async () => {
        throw new Error('offline');
      },
      now: () => 5,
      platform: 'linux',
      write: (text) => void lines.push(text),
    });
    assert.deepEqual(lines, []);
  }));

void test('the installers verify the same release signature identity the update command checks', async () => {
  const script = await readFile('install.sh', 'utf8');
  const powershell = await readFile('install.ps1', 'utf8');
  assert.ok(script.includes(`RELEASE_IDENTITY='${UPDATE.signatureIdentity}'`));
  assert.ok(script.includes(`RELEASE_ISSUER=${UPDATE.signatureIssuer}`));
  assert.ok(script.includes(`RELEASE_DOWNLOAD=${UPDATE.downloadUrl}`));
  assert.ok(powershell.includes(UPDATE.signatureIdentity));
  assert.ok(powershell.includes(UPDATE.signatureIssuer));
});

void test('the seller daemon writes the update notice to its log from the daily check', () =>
  withHome(async (home) => {
    await writeFile(
      join(home, 'update-check.json'),
      `${JSON.stringify({ checkedAt: Date.now(), latest: LATEST })}\n`,
    );
    const lines: string[] = [];
    const updates = logUpdates(released(home), (text) => void lines.push(text));
    await updates.checked;
    updates.stop();
    assert.deepEqual(lines, [
      `Update: v${LATEST} is available (this seller runs v${CURRENT}); run \`gyblos seller update\`.\n`,
    ]);
  }));
