import type { BuyerSession } from '@gyblos/protocol/buyer-auth';

import { FREE_BUYER_CODES, FREE_BUYER_STARTUP } from './constants';
import { FreeBuyerError } from './free-chat-error';
import type { BuyerHost } from './free-startup';
import { renewBuyerSession, type SessionRequest } from './profile-login';
import type { BuyerProfile } from './profile-session';
import { refuse } from './startup-refusal';
import { welcomeAccess } from './welcome-execution';

const GRACE_MS = 30000;
const REFRESH_WINDOW_MS = 60000;
const POLL_MS = 1000;
const RETRY_MS = 10000;
interface Inflight {
  dispatched: () => boolean;
  deadline?: number;
  timer?: ReturnType<typeof setTimeout>;
}

function trackedRequests(now: () => number) {
  const requests = new Map<AbortController, Inflight>();
  function remove(controller: AbortController) {
    clearTimeout(requests.get(controller)?.timer);
    requests.delete(controller);
  }
  function watch(controller: AbortController, dispatched: () => boolean) {
    requests.set(controller, { dispatched });
    return () => remove(controller);
  }
  function stop(controller: AbortController, sent: boolean) {
    remove(controller);
    controller.abort(
      new FreeBuyerError(
        sent ? FREE_BUYER_CODES.TIMEOUT : FREE_BUYER_CODES.CANCELLED,
      ),
    );
  }
  function cancel(invalid: boolean, global: boolean) {
    for (const [controller, job] of requests) {
      if (!invalid && job.deadline === undefined) continue;
      const sent = job.dispatched();
      if (
        global ||
        !sent ||
        (job.deadline !== undefined && job.deadline <= now())
      ) {
        stop(controller, sent);
      } else if (job.deadline === undefined) {
        job.deadline = now() + GRACE_MS;
        job.timer = setTimeout(() => stop(controller, true), GRACE_MS);
        job.timer.unref();
      }
    }
  }
  return { watch, cancel };
}

function live(session: BuyerSession, now: number) {
  return session.expiresAt > now && session.refreshExpiresAt > now;
}
export function sessionAccess(
  profile: BuyerProfile,
  request: SessionRequest,
  now: () => number = Date.now,
) {
  const active = trackedRequests(now);
  let current: BuyerSession | undefined;
  let stopped = false;
  let renewal: Promise<void> | undefined;
  let checking: Promise<boolean> | undefined;
  let retryAt = 0;
  const valid = () => !stopped && !!current && live(current, now());
  async function sync() {
    try {
      const saved = await profile.read();
      const session = saved?.session;
      if (!session || session.expiresAt <= now()) {
        current = undefined;
        active.cancel(true, !!session || !!saved?.revokedAll);
        return false;
      }
      if (
        current?.accessToken !== session.accessToken ||
        current?.refreshToken !== session.refreshToken
      )
        current = await profile.checked(session);
      active.cancel(!valid(), !valid());
      return valid();
    } catch {
      current = undefined;
      active.cancel(true, true);
      return false;
    }
  }
  function check() {
    return (checking ??= sync().finally(() => {
      checking = undefined;
    }));
  }
  async function renew() {
    await check();
    if (stopped || now() < retryAt) return;
    const session = (await profile.read())?.session;
    if (
      !session ||
      session.expiresAt - now() > REFRESH_WINDOW_MS ||
      session.refreshExpiresAt <= now()
    )
      return;
    retryAt = now() + RETRY_MS;
    await renewBuyerSession(profile, request, session.refreshToken);
    await check();
  }
  function refresh() {
    return (renewal ??= renew()
      .catch(() => check().then(() => undefined))
      .finally(() => {
        renewal = undefined;
      }));
  }
  const poll = () => void (renewal ? check() : refresh());
  const timer = setInterval(poll, POLL_MS);
  timer.unref();
  return {
    check,
    valid,
    refresh,
    welcome: welcomeAccess(profile, request, now),
    watch: active.watch,
    buyerAccessToken: () => (valid() ? current?.accessToken : undefined),
    close() {
      stopped = true;
      clearInterval(timer);
      active.cancel(true, true);
    },
  };
}

type Access = ReturnType<typeof sessionAccess>;

export async function startWithBuyerAccess<
  Host extends Pick<BuyerHost, 'close' | 'inspectAndClose'>,
>(
  access: Access,
  start: (ports: {
    sessionAccess: Access;
    buyerAccessToken: Access['buyerAccessToken'];
  }) => Promise<Host>,
): Promise<Host> {
  try {
    if (!(await access.check())) await access.refresh();
    if (!access.valid()) return refuse(FREE_BUYER_STARTUP.LOGIN_REQUIRED);
    const host = await start({
      sessionAccess: access,
      buyerAccessToken: access.buyerAccessToken,
    });
    const inspect = host.inspectAndClose;
    return {
      ...host,
      close: async () => {
        access.close();
        await host.close();
      },
      inspectAndClose: inspect
        ? (...args: Parameters<typeof inspect>) => {
            access.close();
            return inspect(...args);
          }
        : undefined,
    };
  } catch (error) {
    access.close();
    throw error;
  }
}
