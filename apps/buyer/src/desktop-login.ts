import { setTimeout as delay } from 'node:timers/promises';

import { desktopLogin } from '@gyblos/buyer/desktop-login';
import { sessionRequest } from '@gyblos/buyer/profile-login';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import { BUYER_AUTH_ORIGIN, BUYER_LOGIN_KEYS } from '@gyblos/config/buyer-auth';
import { solanaChain } from '@gyblos/config/chain';
import {
  LOGIN_ACTION as A,
  LOGIN_STATE as S,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { keylessBuyerRole } from '@gyblos/node/buyer-payer';
import { loadRole, setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

export async function runDesktopLogin(
  port: NonNullable<NodeJS.Process['parentPort']>,
) {
  const publish = (state: LoginState) => port.postMessage(state);
  const role = P2P_ROLES.BUYER;
  const mint = solanaChain(SOLANA_NETWORKS.MAINNET).usdc;
  function open(nodeId: string) {
    return desktopLogin({
      profile: buyerProfile(process.env, nodeId, BUYER_LOGIN_KEYS),
      nodeId,
      request: sessionRequest(BUYER_AUTH_ORIGIN),
      publish,
      now: Date.now,
      wait: (ms, signal) => delay(ms, undefined, { signal }),
    });
  }
  let client: ReturnType<typeof open> | undefined;
  let queue = Promise.resolve();
  async function run(action: unknown) {
    if (action === A.START) {
      if (!client) {
        publish({ phase: S.WAIT });
        const prepare = keylessBuyerRole(process.env, () =>
          setupRole({ role, mint }),
        );
        client = open((await prepare()).nodeId);
      }
      await client.start();
    } else if (action === A.REFRESH) await client?.restore(true);
    else if (action === A.LOGOUT || action === A.ALL)
      await client?.logout(action === A.ALL);
  }
  port.on('message', ({ data }: { data: unknown }) => {
    if (data === A.LINK || data === A.CANCEL) client?.answer(data === A.LINK);
    else
      queue = queue
        .then(() => run(data))
        .catch(() => publish({ phase: S.FAILED }));
  });
  try {
    const existing = await loadRole(role);
    if (existing.role !== role || existing.mint !== mint)
      throw new Error('Invalid desktop buyer.');
    client = open(existing.nodeId);
    await client.restore();
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      publish({ phase: S.OUT });
    else publish({ phase: S.FAILED });
  }
}
