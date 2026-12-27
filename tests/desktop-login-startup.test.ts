import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { solanaChain } from '@gyblos/config/chain';
import {
  LOGIN_ACTION as A,
  LOGIN_STATE as S,
} from '@gyblos/config/desktop-login';
import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { setupRole } from '@gyblos/node/roles';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { runDesktopLogin } from '../apps/buyer/src/desktop-login';

void test('the login worker keeps running when the other network has a damaged profile on disk', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'desktop-login-startup-'));
  const { env, argv } = process;
  const cwd = process.cwd();
  t.after(async () => {
    process.env = env;
    process.argv = argv;
    process.chdir(cwd);
    await rm(root, { recursive: true, force: true });
  });
  process.chdir(root);
  const own = join(root, 'mainnet');
  const other = join(root, 'devnet');
  for (const [home, network] of [
    [other, SOLANA_NETWORKS.DEVNET],
    [own, SOLANA_NETWORKS.MAINNET],
  ] as const) {
    process.env = {
      ...env,
      GYBLOS_HOME: home,
      [BUYER_SIDECAR.NETWORK_ENVIRONMENT]: network,
    };
    await setupRole({
      role: P2P_ROLES.BUYER,
      mint: solanaChain(network).usdc,
    });
  }
  await writeFile(
    rolePathIn(
      { GYBLOS_HOME: other },
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerProfile,
    ),
    '{"revision":',
    { mode: 0o600 },
  );
  process.argv = [...argv.slice(0, 2), '', other];
  const states: unknown[] = [];
  const port = Object.assign(new EventEmitter(), {
    postMessage: (state: unknown) => states.push(state),
    start: () => {},
  });
  await runDesktopLogin(port);
  assert.deepEqual(states, [{ phase: S.OUT }]);
  port.emit('message', { data: A.START });
  for (let i = 0; i < 200 && states.length < 3; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(states.slice(1), [{ phase: S.WAIT }, { phase: S.FAILED }]);
});
