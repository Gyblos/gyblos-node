import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  BUYER_DISCOVERY,
  BUYER_SELECTION_CODES,
} from '@gyblos/buyer/constants';
import { buyerDiscoveryState } from '@gyblos/buyer/discovery-storage';
import { FILE_MODES } from '@gyblos/config';
import { homeLayout } from '@gyblos/config/home';
import { restrictTree, type AclTools } from '@gyblos/runtime/windows-acl';

import { discoveryRun } from './support/buyer-discovery';

const SID = 'S-1-5-21-1111111111-2222222222-3333333333-1001';
const EVERYONE = 'S-1-1-0';
const WINDOWS_DIRECTORY_MODE = 0o777;
const WINDOWS_FILE_MODE = 0o666;

function acl(exposed: (path: string) => boolean) {
  const reads: string[][] = [];
  const tools: AclTools = {
    run: (file, _args, environment) => {
      if (file.endsWith('whoami.exe'))
        return Promise.resolve(`"DESKTOP\\ana","${SID}"`);
      const paths = (environment?.GYBLOS_ACL_PATHS ?? '').split('\n');
      reads.push(paths);
      return Promise.resolve(
        paths
          .flatMap((path, item) => [
            `item ${item}`,
            `owner ${SID}`,
            ...(exposed(path) ? [SID, EVERYONE] : [SID]).map(
              (sid) => `rule ${sid} Allow`,
            ),
          ])
          .join('\n'),
      );
    },
  };
  return { tools, reads };
}

async function windowsHome() {
  const root = await mkdtemp(join(tmpdir(), 'buyer-discovery-windows-'));
  const environment = { GYBLOS_HOME: root };
  const directory = homeLayout(environment).roles.buyer;
  await mkdir(directory, {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  return {
    environment,
    directory,
    close: () => rm(root, { recursive: true, force: true }),
  };
}

async function windowsModes(directory: string) {
  await chmod(directory, WINDOWS_DIRECTORY_MODE);
  await chmod(
    join(directory, BUYER_DISCOVERY.stateFile),
    WINDOWS_FILE_MODE,
  ).catch(() => undefined);
}

void test('on Windows a private discovery state opens, records and reopens despite Windows mode bits', async () => {
  const home = await windowsHome();
  const run = await discoveryRun();
  const directory = homeLayout(home.environment).roles.buyer;
  const { tools, reads } = acl(() => false);
  const windows = { platform: 'win32' as const, acl: tools };
  try {
    await windowsModes(directory);
    const state = await buyerDiscoveryState(
      home.environment,
      undefined,
      windows,
    );
    assert.equal(await state.observe(run.known), true);
    await windowsModes(directory);
    const reopened = await buyerDiscoveryState(
      home.environment,
      undefined,
      windows,
    );
    assert.equal(
      reopened.eligible(run.config.sellers, run.context.now()).length,
      1,
    );
    assert.ok(
      reads.some((paths) =>
        paths.includes(join(directory, BUYER_DISCOVERY.stateFile)),
      ),
    );
    assert.ok(reads.every((paths) => paths.includes(directory)));
  } finally {
    await run.wire.close();
    await home.close();
  }
});

void test('on Windows a discovery folder or state file other accounts can open is refused', async () => {
  const home = await windowsHome();
  const run = await discoveryRun();
  let exposed = true;
  const { tools } = acl(() => exposed);
  const windows = { platform: 'win32' as const, acl: tools };
  try {
    await assert.rejects(
      buyerDiscoveryState(home.environment, undefined, windows),
      { code: BUYER_SELECTION_CODES.DISCOVERY_STATE },
    );
    exposed = false;
    const state = await buyerDiscoveryState(
      home.environment,
      undefined,
      windows,
    );
    assert.equal(await state.observe(run.known), true);
    exposed = true;
    await assert.rejects(
      buyerDiscoveryState(home.environment, undefined, windows),
      { code: BUYER_SELECTION_CODES.DISCOVERY_STATE },
    );
  } finally {
    await run.wire.close();
    await home.close();
  }
});

void test('on Windows a state file other accounts can open is refused inside a private folder', async () => {
  const home = await windowsHome();
  const run = await discoveryRun();
  const file = join(home.directory, BUYER_DISCOVERY.stateFile);
  let exposedFile = false;
  const { tools } = acl((path) => exposedFile && path === file);
  const windows = { platform: 'win32' as const, acl: tools };
  try {
    const state = await buyerDiscoveryState(
      home.environment,
      undefined,
      windows,
    );
    assert.equal(await state.observe(run.known), true);
    exposedFile = true;
    await assert.rejects(
      buyerDiscoveryState(home.environment, undefined, windows),
      { code: BUYER_SELECTION_CODES.DISCOVERY_STATE },
    );
  } finally {
    await run.wire.close();
    await home.close();
  }
});

void test('on Windows unreadable permissions refuse the discovery state', async () => {
  const home = await windowsHome();
  const blocked: AclTools = {
    run: (file) =>
      file.endsWith('whoami.exe')
        ? Promise.resolve(`"DESKTOP\\ana","${SID}"`)
        : Promise.reject(new Error('PowerShell blocked')),
  };
  try {
    await assert.rejects(
      buyerDiscoveryState(home.environment, undefined, {
        platform: 'win32',
        acl: blocked,
      }),
      { code: BUYER_SELECTION_CODES.DISCOVERY_STATE },
    );
  } finally {
    await home.close();
  }
});

void test('off Windows the Windows mode bits are still refused', async () => {
  const home = await windowsHome();
  const { tools, reads } = acl(() => false);
  try {
    await windowsModes(homeLayout(home.environment).roles.buyer);
    await assert.rejects(
      buyerDiscoveryState(home.environment, undefined, {
        platform: 'linux',
        acl: tools,
      }),
      { code: BUYER_SELECTION_CODES.DISCOVERY_STATE },
    );
    assert.deepEqual(reads, []);
  } finally {
    await home.close();
  }
});

const ICACLS = join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'icacls.exe',
);

async function restrictedHome(root: string, name: string) {
  const environment = { GYBLOS_HOME: join(root, name) };
  const directory = homeLayout(environment).roles.buyer;
  await mkdir(directory, { recursive: true });
  await restrictTree(directory);
  return { environment, directory };
}

void test(
  'on a Windows host the discovery state opens in a restricted buyer folder and refuses an exposed one',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'buyer-discovery-acl-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const run = await discoveryRun();
    t.after(() => run.wire.close());
    const restricted = await restrictedHome(root, 'restricted');
    const state = await buyerDiscoveryState(restricted.environment);
    assert.equal(await state.observe(run.known), true);
    const reopened = await buyerDiscoveryState(restricted.environment);
    assert.equal(
      reopened.eligible(run.config.sellers, run.context.now()).length,
      1,
    );
    const shared = await restrictedHome(root, 'shared');
    await promisify(execFile)(ICACLS, [
      shared.directory,
      '/grant',
      `*${EVERYONE}:(OI)(CI)R`,
    ]);
    await assert.rejects(buyerDiscoveryState(shared.environment), {
      code: BUYER_SELECTION_CODES.DISCOVERY_STATE,
    });
  },
);
