import { setTimeout as sleep } from 'node:timers/promises';

import { buyerSignIn, type SessionRequest } from '@gyblos/buyer/profile-login';
import type { BuyerProfile } from '@gyblos/buyer/profile-session';
import {
  BUYER_AUTH_ROUTES,
  parseBuyerDeviceStart,
} from '@gyblos/protocol/buyer-auth';

import { DEVICE_URL, ERRORS, LIMITS, STATUS } from '../constants';
import { record } from '../contract';
import { uuid } from '../wire';

export type UI =
  Parameters<typeof buyerSignIn> extends [...unknown[], infer Last]
    ? Last
    : never;
type Authorize = (ui: UI, limit: (seconds: number) => void) => Promise<string>;
interface Session {
  expires: number;
  account?: string;
  rejected?: boolean;
}
function empty(status: number) {
  return Response.json({}, { status });
}
export function checkDevice(uri: string, code: string) {
  if (uri !== DEVICE_URL || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code))
    throw Error(ERRORS.AUTH);
}
function present(
  account: string,
  session: Session,
  authorize: Authorize,
  now: () => number,
  current: () => boolean,
) {
  let resolve!: (value: Response) => void;
  const ready = new Promise<Response>((complete) => {
    resolve = complete;
  });
  const ui: UI = {
    display(uri, code) {
      checkDevice(uri, code);
      resolve(
        Response.json({
          userCode: code,
          expiresIn: Math.floor((session.expires - now()) / LIMITS.second),
        }),
      );
    },
    now,
    wait: async (ms) => {
      await sleep(ms);
      if (!current()) throw Error(ERRORS.EXPIRED);
    },
    confirm: async (user) => user === account && current(),
  };
  void authorize(ui, (seconds) => {
    session.expires = Math.min(
      session.expires,
      now() + seconds * LIMITS.second,
    );
  })
    .then((user) => {
      if (user !== account) throw Error(ERRORS.DENIED);
      session.account = account;
    })
    .catch(() => {
      session.rejected = true;
      resolve(empty(STATUS.DOWN));
    });
  return ready;
}
export function devices(
  account: string,
  authorize: Authorize,
  now: () => number,
) {
  const pending = new Map<string, Session>();
  let starts: number[] = [];
  function clear() {
    const time = now();
    for (const [id, session] of pending) {
      if (session.rejected || session.expires <= time) pending.delete(id);
    }
    starts = starts.filter((t) => time - t < LIMITS.loginWindow);
  }
  function poll(data: unknown) {
    clear();
    if (!record(data) || !uuid(data.challenge)) return empty(STATUS.BAD);
    const session = pending.get(data.challenge);
    if (!session) return empty(STATUS.AUTH);
    if (data.cancel === true) {
      pending.delete(data.challenge);
      return Response.json({ ok: true });
    }
    if (!session.account) return empty(STATUS.ACCEPTED);
    pending.delete(data.challenge);
    return session.account === account
      ? Response.json({ accountId: account })
      : empty(STATUS.AUTH);
  }
  async function start(data: unknown) {
    clear();
    if (!record(data) || !uuid(data.challenge) || pending.has(data.challenge))
      return empty(STATUS.BAD);
    if (
      starts.length >= LIMITS.loginStarts ||
      pending.size >= LIMITS.maxActiveDevices
    )
      return empty(STATUS.BUSY);
    const id = data.challenge;
    const created = now();
    const session: Session = {
      expires: created + LIMITS.deviceExpires * LIMITS.second,
    };
    starts.push(created);
    pending.set(id, session);
    return present(account, session, authorize, now, () => {
      clear();
      return pending.get(id) === session;
    });
  }
  return { start, poll };
}
export function buyerLogin(
  account: string,
  node: string,
  profile: BuyerProfile,
  request: SessionRequest,
) {
  return devices(
    account,
    async (ui, limit) => {
      const limited: SessionRequest = async (route, body, signal) => {
        const result = await request(route, body, signal);
        if (route === BUYER_AUTH_ROUTES.START) {
          const start = parseBuyerDeviceStart(result);
          if (start.verificationUri !== DEVICE_URL) throw Error(ERRORS.AUTH);
          limit(start.expiresIn);
        }
        return result;
      };
      return buyerSignIn(profile, node, limited, ui);
    },
    Date.now,
  );
}
