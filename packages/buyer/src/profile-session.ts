import { randomUUID } from 'node:crypto';

import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { openLocalDiagnostics } from '@gyblos/node/diagnostics-startup';
import { assertRoleHome } from '@gyblos/node/home';
import {
  BUYER_AUTH_LIMITS,
  parseBuyerAuthKey,
  parseBuyerSession,
  verifiedBuyerAccessExpiry,
  type BuyerAuthKey,
  type BuyerSession,
} from '@gyblos/protocol/buyer-auth';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import { createDiagnostics } from '@gyblos/runtime/diagnostics';
import {
  acquireProcessLock,
  processLockHeld,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { PROFILE_DIAGNOSTICS as DIAG } from './constants';

type CleanupPhase = (typeof DIAG.phases)[keyof typeof DIAG.phases];

async function cleanup(environment: HomeEnvironment, phase: CleanupPhase) {
  const log = await openLocalDiagnostics(environment, P2P_ROLES.BUYER);
  try {
    createDiagnostics({
      component: DIAG.component,
      operation: DIAG.operation,
      phases: Object.values(DIAG.phases),
      codes: [DIAG.code],
      sink: log.write,
    })
      .start()
      .report({
        phase,
        code: DIAG.code,
        level: DIAGNOSTIC_LEVELS.WARN,
        outcome: DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE,
      });
  } finally {
    await log.close();
  }
}

interface Profile {
  useUsdc?: boolean;
  revision: string;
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
    !('revision' in input) ||
    typeof input.revision !== 'string' ||
    !('accountId' in input) ||
    typeof input.accountId !== 'string' ||
    !/^[1-9][0-9]{0,19}$/u.test(input.accountId)
  )
    return refuse();
  const { accountId, revision } = input;
  const useUsdc = 'useUsdc' in input ? input.useUsdc : undefined;
  if (useUsdc !== undefined && typeof useUsdc !== 'boolean') return refuse();
  const mode = useUsdc === undefined ? {} : { useUsdc };
  if ('session' in input) {
    const session = parseBuyerSession(input.session);
    if (session.accountId !== accountId || 'revokedAll' in input)
      return refuse();
    return { accountId, session, revision, ...mode };
  }
  return {
    accountId,
    revision,
    ...mode,
    revokedAll: 'revokedAll' in input && input.revokedAll === true,
  };
}

async function verifySession(
  value: BuyerSession,
  nodeId: string,
  keys: readonly BuyerAuthKey[],
  now: () => number,
) {
  const session = parseBuyerSession(value);
  const time = now();
  const expiration = await verifiedBuyerAccessExpiry(
    session.accessToken,
    nodeId,
    keys.map(parseBuyerAuthKey),
    time,
  );
  if (
    expiration !== session.expiresAt ||
    session.refreshExpiresAt <= time ||
    session.refreshExpiresAt >=
      session.expiresAt -
        BUYER_AUTH_LIMITS.accessMs +
        BUYER_AUTH_LIMITS.refreshMs +
        BUYER_AUTH_LIMITS.msPerSecond
  )
    return refuse();
  return session;
}

function profileStorage(environment: HomeEnvironment, now: () => number) {
  const reportCleanup = (phase: CleanupPhase) =>
    cleanup(environment, phase).catch(() => undefined);
  const role = P2P_ROLES.BUYER;
  const file = rolePathIn(environment, role, ROLE_FILES.buyerProfile);
  async function read() {
    await assertRoleHome(role, environment);
    const data = await readPrivateFile(file, BUYER_AUTH_LIMITS.maxBodyBytes);
    if (data === undefined) return undefined;
    const value: unknown = JSON.parse(data);
    return parseProfile(value);
  }
  async function update(
    change: (previous: Profile | undefined) => Profile | undefined,
  ) {
    await assertRoleHome(role, environment);
    const lock = await acquireProcessLock(
      rolePathIn(environment, role, ROLE_FILES.buyerProfileLock),
    );
    try {
      const previous = await read();
      const next = change(previous);
      if (next === undefined) return previous;
      await writePrivateFile(
        file,
        JSON.stringify(next),
        BUYER_AUTH_LIMITS.maxBodyBytes,
      );
      return previous;
    } finally {
      await lock.release().catch(() => reportCleanup(DIAG.phases.LOCK));
    }
  }

  async function withRefresh(
    expected: string,
    work: () => Promise<BuyerSession>,
  ) {
    await assertRoleHome(role, environment);
    const lock = await acquireProcessLock(
      rolePathIn(environment, role, ROLE_FILES.buyerRefreshLock),
    );
    try {
      if ((await read())?.session?.refreshToken !== expected) return refuse();
      return await work();
    } finally {
      await lock.release().catch(() => reportCleanup(DIAG.phases.LOCK));
    }
  }
  async function setWelcomeMode(
    expected: string,
    useUsdc: Profile['useUsdc'],
    signal: AbortSignal,
    prior: Profile['useUsdc'],
  ) {
    await update((previous) => {
      signal.throwIfAborted();
      if (
        previous?.session?.refreshToken !== expected ||
        previous.session.expiresAt <= now() ||
        previous.useUsdc !== prior ||
        (useUsdc && prior !== false)
      )
        return refuse();
      return { ...previous, useUsdc };
    });
  }
  return { read, update, withRefresh, reportCleanup, setWelcomeMode };
}

type SessionVersion = { revision: string; refreshToken: string };

function suspended(
  profile: Profile | undefined,
  all: boolean,
  expected?: SessionVersion,
): Profile | undefined {
  if (
    expected &&
    (profile?.revision !== expected.revision ||
      profile.session?.refreshToken !== expected.refreshToken)
  )
    return refuse();
  if (!profile) return undefined;
  return {
    revision: randomUUID(),
    accountId: profile.accountId,
    useUsdc: profile.useUsdc,
    revokedAll: all || profile.revokedAll === true,
  };
}

export function buyerProfile(
  environment: HomeEnvironment,
  nodeId: string,
  keys: readonly BuyerAuthKey[],
  now: () => number = Date.now,
) {
  const { read, update, withRefresh, reportCleanup, setWelcomeMode } =
    profileStorage(environment, now);
  const checked = (value: BuyerSession) =>
    verifySession(value, nodeId, keys, now);
  return {
    read,
    withRefresh,
    reportCleanup,
    checked,
    setWelcomeMode,
    refreshInProgress: () =>
      processLockHeld(
        rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerRefreshLock),
      ),
    async renewable(time: number) {
      const session = (await read())?.session;
      return (
        !!session &&
        session.expiresAt <= time &&
        session.refreshExpiresAt > time
      );
    },
    async login(
      value: BuyerSession,
      confirmed: boolean,
      expected?: { revision?: string },
    ) {
      const session = await checked(value);
      await update((previous) => {
        if (expected && previous?.revision !== expected.revision)
          return refuse();
        if (previous ? previous.accountId !== session.accountId : !confirmed)
          return refuse();
        return {
          session,
          accountId: session.accountId,
          useUsdc: previous?.useUsdc,
          revision: randomUUID(),
        };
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
        return {
          session,
          accountId: session.accountId,
          useUsdc: previous.useUsdc,
          revision: previous.revision,
        };
      });
    },
    async suspend(all = false, expected?: SessionVersion) {
      const previous = await update((profile) =>
        suspended(profile, all, expected),
      );
      return previous?.session;
    },
  };
}

export type BuyerProfile = ReturnType<typeof buyerProfile>;
