import { setTimeout as sleep } from 'node:timers/promises';

import { buyerSignIn, type SessionRequest } from '@gyblos/buyer/profile-login';
import type { BuyerProfile } from '@gyblos/buyer/profile-session';
import {
  BUYER_AUTH_ROUTES,
  parseBuyerDeviceStart,
} from '@gyblos/protocol/buyer-auth';

import { DEVICE_URL, ERRORS, HOST, LIMITS, STATUS } from '../constants';
import { record } from '../contract';
import { uuid } from '../wire';

type UI =
  Parameters<typeof buyerSignIn> extends [...unknown[], infer Last]
    ? Last
    : never;
type Authorize = (ui: UI) => Promise<string>;
interface Session {
  expires: number;
  last: number;
  account?: string;
  rejected?: boolean;
}
function empty(status: number) {
  return Response.json({}, { status });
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
      if (session.expires <= time || time - session.last > HOST.deviceIdle)
        pending.delete(id);
    }
    starts = starts.filter((t) => time - t < LIMITS.loginWindow);
  }
  function poll(data: unknown) {
    clear();
    if (!record(data) || !uuid(data.challenge)) return empty(STATUS.BAD);
    const session = pending.get(data.challenge);
    if (!session) return empty(STATUS.AUTH);
    session.last = now();
    if (!session.account && !session.rejected) return empty(STATUS.ACCEPTED);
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
    const session: Session = {
      expires: now() + LIMITS.deviceExpires * LIMITS.second,
      last: now(),
    };
    starts.push(session.last);
    pending.set(id, session);
    let resolve!: (value: Response) => void;
    const ready = new Promise<Response>((complete) => {
      resolve = complete;
    });
    const ui: UI = {
      display(uri, code) {
        if (uri !== DEVICE_URL || !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code))
          throw Error(ERRORS.AUTH);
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
        clear();
        if (pending.get(id) !== session) throw Error(ERRORS.EXPIRED);
      },
      confirm: async (user) => user === account && pending.get(id) === session,
    };
    void authorize(ui)
      .then((user) => {
        if (user !== account) throw Error(ERRORS.DENIED);
        session.account = account;
        session.expires = now() + HOST.verificationGrace;
      })
      .catch(() => {
        session.rejected = true;
        resolve(empty(STATUS.DOWN));
      });
    return ready;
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
    async (ui) => {
      const limited: SessionRequest = async (route, body, signal) => {
        const result = await request(route, body, signal);
        if (
          route === BUYER_AUTH_ROUTES.START &&
          parseBuyerDeviceStart(result).verificationUri !== DEVICE_URL
        )
          throw Error(ERRORS.AUTH);
        return result;
      };
      return buyerSignIn(profile, node, limited, ui);
    },
    Date.now,
  );
}
