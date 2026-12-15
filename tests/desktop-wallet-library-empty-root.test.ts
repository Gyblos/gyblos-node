import assert from 'node:assert/strict';
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import {
  DESKTOP_WALLET_LIBRARY,
  desktopWalletLibraryTemporary,
} from '@gyblos/config/home-desktop';
import { WALLET, WALLET_STATUS } from '@gyblos/desktop/wallet';

import {
  activateRoot,
  activateRootEntries,
  CANARY,
  livePid,
} from './support/wallet-library-lock';

const TEMPORARY_ID = '0f8c1e2a-3b4d-4e5f-8a9b-0c1d2e3f4a5b';
const VERSION_ONE_ID = '0f8c1e2a-3b4d-1e5f-8a9b-0c1d2e3f4a5b';
const HOUR_MS = 60 * 60 * 1000;

void test('a root holding only the library lock and its own temporary names creates a fresh wallet', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      await mkdir(
        desktopWalletLibraryTemporary(
          lock,
          DESKTOP_WALLET_LIBRARY.STAGING,
          TEMPORARY_ID,
        ),
        { mode: 0o700 },
      );
      await mkdir(
        desktopWalletLibraryTemporary(
          lock,
          DESKTOP_WALLET_LIBRARY.RETIRED,
          TEMPORARY_ID,
        ),
        { mode: 0o700 },
      );
    }),
    WALLET_STATUS.READY,
  );
});

void test('a root holding only the library lock file creates a fresh wallet', async (context) => {
  assert.equal(
    await activateRoot(context, async () => undefined),
    WALLET_STATUS.READY,
  );
});

void test('a lock with a live owner on a fresh root is not an empty root and creates no wallet', async (context) => {
  const result = await activateRootEntries(context, async (lock) => {
    await writeFile(
      join(lock, DESKTOP_WALLET_LIBRARY.LOCK_OWNER),
      String(livePid(context)),
    );
  });
  assert.equal(result.status, WALLET_STATUS.UNAVAILABLE);
  assert.equal(result.names.includes(WALLET.DIRECTORY), false);
});

void test('an own staging directory whose owner record is not a process id still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      const staging = desktopWalletLibraryTemporary(
        lock,
        DESKTOP_WALLET_LIBRARY.STAGING,
        TEMPORARY_ID,
      );
      await mkdir(staging, { mode: 0o700 });
      await writeFile(
        join(staging, DESKTOP_WALLET_LIBRARY.LOCK_OWNER),
        CANARY,
        {
          mode: 0o600,
        },
      );
    }),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});

void test('a staging name whose suffix is not a v4 uuid still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      await mkdir(
        desktopWalletLibraryTemporary(
          lock,
          DESKTOP_WALLET_LIBRARY.STAGING,
          VERSION_ONE_ID,
        ),
        { mode: 0o700 },
      );
    }),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});

void test('any other entry beside the library lock still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      await mkdir(`${lock}.staging-notes`, { mode: 0o700 });
    }),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});

void test('a temporary name of the library lock that holds other content still needs recovery', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      const staging = desktopWalletLibraryTemporary(
        lock,
        DESKTOP_WALLET_LIBRARY.STAGING,
        TEMPORARY_ID,
      );
      await mkdir(staging, { mode: 0o700 });
      await writeFile(join(staging, 'wallet.enc'), CANARY, { mode: 0o600 });
    }),
    WALLET_STATUS.RECOVERY_REQUIRED,
  );
});

void test('an empty lock directory with no owner record on a fresh root is not an empty root', async (context) => {
  const result = await activateRootEntries(context, async (lock) => {
    await rm(join(lock, DESKTOP_WALLET_LIBRARY.LOCK_OWNER));
  });
  assert.equal(result.status, WALLET_STATUS.UNAVAILABLE);
  assert.equal(result.names.includes(WALLET.DIRECTORY), false);
});

void test('an empty lock directory with no owner record older than the grace period is abandoned', async (context) => {
  assert.equal(
    await activateRoot(context, async (lock) => {
      await rm(join(lock, DESKTOP_WALLET_LIBRARY.LOCK_OWNER));
      const past = new Date(Date.now() - HOUR_MS);
      await utimes(lock, past, past);
    }),
    WALLET_STATUS.READY,
  );
});
