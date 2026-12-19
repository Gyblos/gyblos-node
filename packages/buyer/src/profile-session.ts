import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { assertRoleHome } from '@gyblos/node/home';
import {
  BUYER_AUTH_LIMITS,
  parseBuyerSession,
  verifiedBuyerAccessExpiry,
  type BuyerAuthKey,
  type BuyerSession,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

interface Profile {
  accountId: string;
  session?: BuyerSession;
  revokedAll?: boolean;
}

function refuse(): never {
  throw new Error('Buyer session unavailable for this profile.');
}

function parseProfile(input: unknown): Profile {
  if (
    !input ||
    typeof input !== 'object' ||
    !('accountId' in input) ||
    typeof input.accountId !== 'string' ||
    !/^[1-9][0-9]{0,19}$/u.test(input.accountId)
  )
    return refuse();
  const accountId = input.accountId;
  if ('session' in input) {
    const session = parseBuyerSession(input.session);
    if (session.accountId !== accountId || 'revokedAll' in input)
      return refuse();
    return { accountId, session };
  }
  return {
    accountId,
    revokedAll: 'revokedAll' in input && input.revokedAll === true,
  };
}

export function buyerProfile(
  environment: HomeEnvironment,
  nodeId: string,
  keys: readonly BuyerAuthKey[],
  now: () => number = Date.now,
) {
  const role = P2P_ROLES.BUYER;
  const file = rolePathIn(environment, role, ROLE_FILES.buyerProfile);
  async function read() {
    await assertRoleHome(role, environment);
    const data = await readPrivateFile(file, BUYER_AUTH_LIMITS.maxBodyBytes);
    if (data === undefined) return undefined;
    const value: unknown = JSON.parse(data);
    return parseProfile(value);
  }
  async function update(change: (previous: Profile | undefined) => Profile) {
    await assertRoleHome(role, environment);
    const lock = await acquireProcessLock(
      rolePathIn(environment, role, ROLE_FILES.buyerProfileLock),
    );
    try {
      const previous = await read();
      const next = change(previous);
      await writePrivateFile(
        file,
        JSON.stringify(next),
        BUYER_AUTH_LIMITS.maxBodyBytes,
      );
      return previous;
    } finally {
      await lock.release();
    }
  }
  async function checked(value: BuyerSession) {
    const session = parseBuyerSession(value);
    const time = now();
    const expiration = await verifiedBuyerAccessExpiry(
      session.accessToken,
      nodeId,
      keys,
      time,
    );
    if (
      expiration !== session.expiresAt ||
      session.refreshExpiresAt <= time ||
      session.refreshExpiresAt > time + BUYER_AUTH_LIMITS.refreshMs
    )
      return refuse();
    return session;
  }
  return {
    read,
    checked,
    async login(value: BuyerSession, confirmed: boolean) {
      const session = await checked(value);
      await update((previous) => {
        if (previous ? previous.accountId !== session.accountId : !confirmed)
          return refuse();
        return { session, accountId: session.accountId };
      });
    },
    async rotate(expected: string, value: BuyerSession) {
      const session = await checked(value);
      await update((previous) => {
        if (
          previous?.session?.refreshToken !== expected ||
          previous.accountId !== session.accountId
        )
          return refuse();
        return { session, accountId: session.accountId };
      });
    },
    async suspend(all = false) {
      const previous = await update((profile) => {
        if (!profile) return refuse();
        return {
          accountId: profile.accountId,
          revokedAll: all || profile.revokedAll === true,
        };
      });
      return previous?.session;
    },
  };
}

export type BuyerProfile = ReturnType<typeof buyerProfile>;
