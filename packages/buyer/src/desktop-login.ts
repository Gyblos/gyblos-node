import {
  parseWelcome,
  LOGIN_STATE as S,
  WELCOME_STATUS as W,
  WELCOME_OFFER,
  type LoginState,
  type Welcome,
} from '@gyblos/config/desktop-login';
import {
  BUYER_AUTH_LIMITS,
  BUYER_AUTH_ROUTES,
  BUYER_AUTH_ERRORS as ERROR,
  type BuyerSession,
} from '@gyblos/protocol/buyer-auth';
import { CLAIM_STATUS } from '@gyblos/protocol/free-credit';

import {
  buyerSignIn,
  buyerSignOut,
  currentBuyerSession,
  scheduledBuyerSession,
  type SessionRequest,
} from './profile-login';
import type { BuyerProfile } from './profile-session';

interface Options {
  otherProfile: () => Promise<BuyerProfile | undefined>;
  profile: BuyerProfile;
  nodeId: string;
  request: SessionRequest;
  publish: (state: LoginState) => void;
  now: () => number;
  wait: (delay: number, signal: AbortSignal) => Promise<void>;
}

async function linkedAccount(otherProfile: Options['otherProfile']) {
  return (await (await otherProfile())?.read())?.accountId;
}

async function signOutOther({ otherProfile, request }: Options, all: boolean) {
  const other = await otherProfile();
  if (other)
    await (all ? other.suspend(true) : buyerSignOut(other, false, request));
}

type Activate = (
  session: BuyerSession | undefined,
  welcome?: Welcome,
  mode?: boolean,
) => Promise<void>;

function devicePrompt(
  { profile, nodeId, request, publish, now, wait, otherProfile }: Options,
  active: Activate,
) {
  let pending: AbortController | undefined;
  let confirm: ((answer: boolean) => void) | undefined;

  async function start() {
    const controller = new AbortController();
    pending = controller;
    const { signal } = controller;
    publish({ phase: S.WAIT });
    let mismatch = false;
    try {
      const previous = await profile.read();
      const linked = await linkedAccount(otherProfile);
      if (previous && linked && previous.accountId !== linked)
        return publish({ phase: S.MISMATCH });
      signal.throwIfAborted();
      await buyerSignIn(
        {
          ...profile,
          async login(value, confirmed, expected) {
            const current = await linkedAccount(otherProfile);
            signal.throwIfAborted();
            mismatch =
              (!!previous && previous.accountId !== value.accountId) ||
              (!!linked && linked !== value.accountId) ||
              (!!current && current !== value.accountId);
            if (mismatch) throw new Error('Account mismatch');
            pending = undefined;
            await profile.login(value, confirmed, expected);
          },
        },
        nodeId,
        async (route, body) => {
          if (route !== BUYER_AUTH_ROUTES.LOGOUT) signal.throwIfAborted();
          return request(route, body);
        },
        {
          now,
          wait: (ms) => wait(ms, signal),
          display: (_, code) => {
            signal.throwIfAborted();
            publish({ phase: S.CODE, code });
          },
          confirm: async (accountId) => {
            signal.throwIfAborted();
            return new Promise<boolean>((resolve) => {
              confirm = resolve;
              publish({ phase: S.LINK, accountId });
            });
          },
        },
      );
      const stored = await profile.read();
      await active(
        stored?.session && (await profile.checked(stored.session)),
        undefined,
        stored?.useUsdc,
      );
    } catch {
      publish({
        phase: signal.aborted ? S.OUT : mismatch ? S.MISMATCH : S.FAILED,
      });
    } finally {
      confirm = undefined;
      pending = undefined;
    }
  }
  function answer(accepted: boolean) {
    if (!pending || (accepted && !confirm)) return;
    if (!accepted) pending.abort();
    confirm?.(accepted);
    confirm = undefined;
  }
  return { start, answer };
}

export function desktopLogin(options: Options) {
  const { profile, request, publish } = options;
  let busy = false;
  const prompt = devicePrompt(options, active);
  async function start() {
    if (busy) return;
    busy = true;
    try {
      await prompt.start();
    } finally {
      busy = false;
    }
  }
  async function active(
    session: BuyerSession | undefined,
    welcome?: Welcome,
    useUsdc?: boolean,
    signal?: AbortSignal,
  ) {
    if (!session) return publish({ phase: S.OUT });
    const linked = await linkedAccount(options.otherProfile);
    if (signal?.aborted) return;
    if (linked && linked !== session.accountId)
      return publish({ phase: S.MISMATCH });
    publish({
      phase: S.ACTIVE,
      accountId: session.accountId,
      expiresAt: Math.min(
        session.expiresAt,
        options.now() + BUYER_AUTH_LIMITS.accessMs,
      ),
      ...(welcome && { welcome }),
      ...(typeof useUsdc === 'boolean' && { useUsdc }),
    });
  }
  const { welcome, cancel } = creditReader(options, () => busy, active);
  async function restore(rotate = false) {
    cancel();
    if (busy) return;
    busy = true;
    try {
      await active(
        rotate
          ? await scheduledBuyerSession(profile, request, options.now)
          : await currentBuyerSession(profile, request),
        undefined,
        (await profile.read())?.useUsdc,
      );
    } catch {
      publish({ phase: S.FAILED });
    } finally {
      busy = false;
    }
  }
  async function logout(all: boolean) {
    cancel();
    if (busy) return;
    busy = true;
    publish({ phase: S.ENDING });
    try {
      const results = await Promise.allSettled([
        buyerSignOut(profile, all, request),
        signOutOther(options, all),
      ]);
      if (results.some((result) => result.status === 'rejected'))
        return publish({ phase: S.REVOKE_FAILED });
      publish({ phase: S.OUT });
    } catch {
      publish({ phase: S.REVOKE_FAILED });
    } finally {
      busy = false;
    }
  }
  return { start, answer: prompt.answer, restore, logout, welcome };
}

function creditReader(
  options: Options,
  busy: () => boolean,
  active: (
    session: BuyerSession,
    status?: Welcome,
    useUsdc?: boolean,
    signal?: AbortSignal,
  ) => Promise<void>,
) {
  const { profile, request } = options;
  let pending: AbortController | undefined;
  function cancel() {
    pending?.abort();
    pending = undefined;
  }
  async function welcome(claim: boolean, confirmWallet = false) {
    if (busy() || (pending && !confirmWallet)) return;
    cancel();
    const check = new AbortController();
    pending = check;
    try {
      const current = await profile.read();
      const saved = current?.session;
      const session = saved && (await profile.checked(saved));
      const linked = await linkedAccount(options.otherProfile);
      if (
        !session ||
        session.expiresAt <= options.now() ||
        (linked && linked !== session.accountId)
      )
        return;
      if (check.signal.aborted) return;
      const prior = current?.useUsdc;
      const choose = (useUsdc: boolean | undefined, from: typeof prior) =>
        profile.setWelcomeMode(
          session.refreshToken,
          useUsdc,
          check.signal,
          from,
        );
      if (claim) await choose(false, prior);
      else if (confirmWallet && prior === false) {
        await choose(true, false);
        if (check.signal.aborted) return;
        await active(session, undefined, true, check.signal);
      }
      const { status, refused } = await readWelcome(
        request,
        claim,
        session.refreshToken,
        check.signal,
      );
      if (check.signal.aborted || session.expiresAt <= options.now()) return;
      if (claim && refused && prior !== false) await choose(prior, false);
      else if (
        !claim &&
        prior === undefined &&
        (status.status === W.GRANTED || status.status === W.EXPIRED)
      )
        await choose(false, undefined);
      const latest = await profile.read();
      if (
        !check.signal.aborted &&
        latest?.session?.refreshToken === session.refreshToken
      )
        await active(session, status, latest.useUsdc, check.signal);
    } finally {
      if (pending === check) pending = undefined;
    }
  }
  return { welcome, cancel };
}
const REFUSED_CLAIM: ReadonlySet<string> = new Set([
  W.FULL,
  W.YOUNG,
  ERROR.INVALID,
  ERROR.UNAUTHORIZED,
  ERROR.DENIED,
  ERROR.EXPIRED,
  ERROR.RATE_LIMITED,
]);
export async function readWelcome(
  request: SessionRequest,
  claim: boolean,
  refreshToken: string,
  signal: AbortSignal,
): Promise<{ status: Welcome; refused: boolean }> {
  let refusal = '';
  const data = await request(
    claim ? BUYER_AUTH_ROUTES.CREDIT_CLAIM : BUYER_AUTH_ROUTES.CREDIT_STATUS,
    { refreshToken },
    signal,
  ).catch((error: unknown) => {
    if (error instanceof Error) refusal = error.message;
    return undefined;
  });

  const parsed = parseWelcome(data);
  const status: Welcome =
    parsed.status === CLAIM_STATUS.ELIGIBLE &&
    (!data ||
      typeof data !== 'object' ||
      !('valueUsdMicros' in data) ||
      data.valueUsdMicros !== WELCOME_OFFER.valueUsdMicros ||
      !('grantTtlDays' in data) ||
      data.grantTtlDays !== WELCOME_OFFER.grantTtlDays)
      ? { status: W.UNAVAILABLE }
      : parsed;
  return { status, refused: REFUSED_CLAIM.has(refusal || status.status) };
}
