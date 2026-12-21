import assert from 'node:assert/strict';
import { lstat, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  ONBOARDING_STAGE,
  onboardingStep,
} from '@gyblos/desktop/onboarding-state';
import {
  BACKUP_ACTION,
  BACKUP_FLOW,
  BACKUP_LOCATION_ACTION,
  BACKUP_RESULT,
  backupFolderLabel,
  createBackupFlow,
  createBackupLocation,
  createWalletService,
  parseBackupLocation,
  WALLET,
  WALLET_STATUS,
} from '@gyblos/desktop/wallet';
import { createWalletHandlers } from '@gyblos/desktop/wallet-handlers';

import {
  disposableProtection,
  TEST_BACKUP_PASSWORD,
} from './support/portable-backup-fixture';

const create = {
  action: BACKUP_ACTION.CREATE,
  password: TEST_BACKUP_PASSWORD,
};
async function fixture(
  run: (context: {
    home: string;
    wallet: ReturnType<typeof createWalletService>;
    signal: AbortSignal;
  }) => Promise<void>,
) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-recovery-file-'));
  try {
    const wallet = createWalletService(
      join(home, 'identity'),
      disposableProtection(),
    );
    await wallet.summary();
    await run({ home, wallet, signal: new AbortController().signal });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

void test('saving a recovery file checks it in the same call and never replaces an earlier file', async () => {
  await fixture(async ({ home, wallet, signal }) => {
    const target = join(home, BACKUP_FLOW.FILENAME);
    const saved: string[] = [];
    const flow = createBackupFlow(
      wallet,
      {
        approve: async () => true,
        save: async () => target,
        saved: (path) => void saved.push(path),
        select: async () => null,
      },
      signal,
    );
    assert.equal(await flow.run(create), BACKUP_RESULT.VERIFIED);
    assert.equal((await wallet.summary()).backupVerified, true);
    const first = await readFile(target);
    assert.equal(await flow.run(create), BACKUP_RESULT.VERIFIED);
    assert.deepEqual(await readFile(target), first);
    const second = join(home, 'gyblos-recovery-file (2).json');
    assert.deepEqual(saved, [target, second]);
    if (process.platform !== 'win32')
      assert.equal((await lstat(second)).mode & 0o777, 0o600);
  });
});

void test('a recovery file that does not open after saving is kept, unchecked and reported apart', async () => {
  await fixture(async ({ home, wallet, signal }) => {
    const target = join(home, BACKUP_FLOW.FILENAME);
    const saved: string[] = [];
    const other = {
      ...wallet,
      summary: async () => ({
        ...(await wallet.summary()),
        address: '11111111111111111111111111111111',
      }),
    };
    const flow = createBackupFlow(
      other,
      {
        approve: async () => true,
        save: async () => target,
        saved: (path) => void saved.push(path),
        select: async () => null,
      },
      signal,
    );
    assert.equal(await flow.run(create), BACKUP_RESULT.CHECK_FAILED);
    assert.deepEqual((await readdir(home)).sort(), [
      BACKUP_FLOW.FILENAME,
      'identity',
    ]);
    assert.equal((await wallet.summary()).backupVerified, false);
    assert.deepEqual(saved, []);
  });
});

void test('the recovery file name and its location labels never carry a home directory', async () => {
  assert.equal(BACKUP_FLOW.FILENAME, 'gyblos-recovery-file.json');
  const home = join(tmpdir(), 'synthetic-user');
  const documents = join(home, 'Documents');
  const picks: string[] = [];
  let next: string | null = null;
  const location = createBackupLocation(documents, home, async (path) => {
    picks.push(path);
    return next;
  });
  assert.deepEqual(location.view(), { folder: 'Documents', saved: null });
  assert.equal(location.target(), join(documents, BACKUP_FLOW.FILENAME));
  assert.deepEqual(await location.change(), {
    folder: 'Documents',
    saved: null,
  });
  assert.deepEqual(picks, [join(documents, BACKUP_FLOW.FILENAME)]);
  next = join(home, 'Backups', 'mine.json');
  assert.deepEqual(await location.change(), { folder: 'Backups', saved: null });
  assert.equal(location.target(), next);
  location.saved(next);
  assert.deepEqual(location.view(), {
    folder: 'Backups',
    saved: 'Backups/mine.json',
  });
  next = join(home, 'top.json');
  const view = await location.change();
  assert.equal(view.folder, 'Home folder');
  assert.equal(backupFolderLabel(home, home), 'Home folder');
  assert.equal(backupFolderLabel('/', home), 'Selected folder');
  for (const label of [view.folder, view.saved ?? '', 'Backups/mine.json'])
    assert.equal(label.includes(home), false);
});

void test('the renderer accepts only bounded display labels for the recovery file', () => {
  assert.deepEqual(parseBackupLocation({ folder: 'Documents', saved: null }), {
    folder: 'Documents',
    saved: null,
  });
  for (const value of [
    { folder: '/Users/someone/Documents', saved: null },
    { folder: 'Documents', saved: 'C:\\Users\\someone\\file.json' },
    { folder: 'Documents', saved: null, path: '/private' },
    { folder: 'x'.repeat(300), saved: null },
    null,
  ])
    assert.equal(parseBackupLocation(value), null);
});

void test('location and guide requests refuse foreign frames, extra arguments and unknown actions', async () => {
  const contents = {};
  const frame = {};
  const event = { sender: contents, senderFrame: frame };
  const wallet = {
    status: WALLET_STATUS.READY,
    address: '11111111111111111111111111111111',
    backupVerified: false,
    fundingEnabled: false,
  } as const;
  const session = {
    hasStoredWallet: async () => {
      return true;
    },
    chooseRecovery: async () => {
      return null;
    },
    discardRecovery: () => {},
    activate: async () => ({ wallet, wallets: [wallet] }),
    summary: async () => wallet,
    collection: async () => ({ wallet, wallets: [wallet] }),
    run: async () => BACKUP_RESULT.FAILED,
    backup: async () => BACKUP_RESULT.FAILED,
    copy: async () => false,
    privateKey: async () => null,
  };
  const calls: string[] = [];
  const handlers = createWalletHandlers(
    session,
    { contents, mainFrame: () => frame, destroyed: () => false },
    () => {},
    {
      location: async (action) => {
        calls.push(action);
        return { folder: 'Documents', saved: null };
      },
      guide: async () => {
        calls.push('guide');
        throw new Error('synthetic open failure');
      },
      confirmPrivateKey: async () => false,
    },
  );
  assert.equal(
    await handlers.guide({ sender: contents, senderFrame: {} }, []),
    false,
  );
  assert.equal(await handlers.guide(event, [WALLET.GUIDE_URL]), false);
  assert.equal(await handlers.location(event, ['open']), null);
  assert.equal(await handlers.location(event, []), null);
  assert.equal(
    await handlers.location({ sender: {}, senderFrame: frame }, [
      BACKUP_LOCATION_ACTION.READ,
    ]),
    null,
  );
  assert.deepEqual(calls, []);
  assert.equal(await handlers.guide(event, []), true);
  assert.deepEqual(
    await handlers.location(event, [BACKUP_LOCATION_ACTION.CHANGE]),
    { folder: 'Documents', saved: null },
  );
  assert.deepEqual(calls, ['guide', BACKUP_LOCATION_ACTION.CHANGE]);
});

void test('the guide link opens the first-open docs section, which exists in both languages', async () => {
  assert.equal(
    WALLET.GUIDE_URL,
    'https://docs.gyblos.com/en/buyers/desktop-app#first-open',
  );
  const page = (file: string) =>
    readFile(
      new URL('../apps/docs/content/docs/buyers/' + file, import.meta.url),
      'utf8',
    );
  assert.match(await page('desktop-app.mdx'), /\[#first-open\]/);
  assert.match(await page('desktop-app.es.mdx'), /\[#primer-inicio\]/);
});

void test('the wallet gate has two steps: set up, then save the recovery file', () => {
  assert.deepEqual(onboardingStep(ONBOARDING_STAGE.SETUP), {
    current: 1,
    total: 2,
  });
  assert.deepEqual(onboardingStep(ONBOARDING_STAGE.LOADING), {
    current: 1,
    total: 2,
  });
  assert.deepEqual(onboardingStep(ONBOARDING_STAGE.BACKUP), {
    current: 2,
    total: 2,
  });
  assert.equal(onboardingStep(ONBOARDING_STAGE.DONE), null);
  assert.equal(Object.hasOwn(ONBOARDING_STAGE, 'VERIFY'), false);
});

void test('every location label the host builds is one the renderer accepts', async () => {
  const home = join(tmpdir(), 'synthetic-user');
  const picks = [
    join(home, '~drafts', BACKUP_FLOW.FILENAME),
    join(home, 'back\\slash', BACKUP_FLOW.FILENAME),
    join(home, 'C:folder', BACKUP_FLOW.FILENAME),
    join(home, 'Backups', `${'x'.repeat(250)}.json`),
  ];
  for (const pick of picks) {
    const location = createBackupLocation(
      join(home, 'Documents'),
      home,
      async () => pick,
    );
    await location.change();
    location.saved(pick);
    const view = location.view();
    assert.deepEqual(parseBackupLocation(view), view, pick);
  }
});

void test('a recovery file that opens but whose check cannot be recorded is never reported as not opening', async () => {
  await fixture(async ({ home, wallet, signal }) => {
    const target = join(home, BACKUP_FLOW.FILENAME);
    const saved: string[] = [];
    const flow = createBackupFlow(
      {
        ...wallet,
        rememberBackup: async () => {
          throw new Error('synthetic record failure');
        },
      },
      {
        approve: async () => true,
        save: async () => target,
        saved: (path) => void saved.push(path),
        select: async () => null,
      },
      signal,
    );
    assert.equal(await flow.run(create), BACKUP_RESULT.FAILED);
    assert.ok((await readFile(target)).length > 0);
    assert.equal((await wallet.summary()).backupVerified, false);
    assert.deepEqual(saved, []);
  });
});
