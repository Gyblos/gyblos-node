import {
  LOGIN_STATE as S,
  type LoginState,
} from '@gyblos/config/desktop-login';
import {
  BUYER_AUTH_ROUTES,
  type BuyerSession,
} from '@gyblos/protocol/buyer-auth';

import {
  buyerSignIn,
  buyerSignOut,
  currentBuyerSession,
  renewBuyerSession,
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

function devicePrompt(
  { profile, nodeId, request, publish, now, wait, otherProfile }: Options,
  active: (session: BuyerSession | undefined) => Promise<void>,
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
      const stored = (await profile.read())?.session;
      await active(stored && (await profile.checked(stored)));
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
  async function active(session: BuyerSession | undefined) {
    const linked = await linkedAccount(options.otherProfile);
    if (!session) return publish({ phase: S.OUT });
    if (linked && linked !== session.accountId)
      return publish({ phase: S.MISMATCH });
    publish({
      phase: S.ACTIVE,
      accountId: session.accountId,
      expiresAt: session.expiresAt,
    });
  }
  async function restore(rotate = false) {
    if (busy) return;
    busy = true;
    try {
      const saved = rotate ? (await profile.read())?.session : undefined;
      await active(
        saved
          ? await renewBuyerSession(profile, request, saved.refreshToken)
          : await currentBuyerSession(profile, request),
      );
    } catch {
      publish({ phase: S.FAILED });
    } finally {
      busy = false;
    }
  }
  async function logout(all: boolean) {
    if (busy) return;
    busy = true;
    publish({ phase: S.ENDING });
    try {
      async function logoutOther() {
        const other = await options.otherProfile();
        if (other)
          await (all
            ? other.suspend(true)
            : buyerSignOut(other, false, request));
      }
      const results = await Promise.allSettled([
        buyerSignOut(profile, all, request),
        logoutOther(),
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
  return { start, answer: prompt.answer, restore, logout };
}
