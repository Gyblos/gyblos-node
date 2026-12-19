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
  profile: BuyerProfile;
  nodeId: string;
  request: SessionRequest;
  publish: (state: LoginState) => void;
  now: () => number;
  wait: (delay: number, signal: AbortSignal) => Promise<void>;
}

function devicePrompt(
  { profile, nodeId, request, publish, now, wait }: Options,
  active: (session: BuyerSession | undefined) => void,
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
      await buyerSignIn(
        {
          ...profile,
          async login(value, confirmed, expected) {
            signal.throwIfAborted();
            mismatch = !!previous && previous.accountId !== value.accountId;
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
      active(stored && (await profile.checked(stored)));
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
  function active(session: BuyerSession | undefined) {
    if (!session) return publish({ phase: S.OUT });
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
      active(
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
      await buyerSignOut(profile, all, request);
      publish({ phase: S.OUT });
    } catch {
      publish({ phase: S.REVOKE_FAILED });
    } finally {
      busy = false;
    }
  }
  return { start, answer: prompt.answer, restore, logout };
}
