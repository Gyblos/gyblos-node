import { readWelcome } from '@gyblos/buyer/desktop-login';
import {
  scheduledBuyerSession,
  type SessionRequest,
} from '@gyblos/buyer/profile-login';
import type { BuyerProfile } from '@gyblos/buyer/profile-session';
import { WELCOME_STATUS as W } from '@gyblos/config/desktop-login';

import { ERRORS, HOST, STATUS } from '../constants';
import type { Offer } from './catalog';

function accessFor(
  profile: BuyerProfile,
  request: SessionRequest,
  account: string,
) {
  return async () => {
    const session = await scheduledBuyerSession(profile, request, Date.now);
    if (
      !session ||
      session.accountId !== account ||
      session.expiresAt <= Date.now()
    )
      return undefined;
    return session;
  };
}
export function sponsored(
  profile: BuyerProfile,
  request: SessionRequest,
  account: string,
  enabled: boolean,
  list: () => Promise<Offer[]>,
) {
  const current = accessFor(profile, request, account);
  async function access() {
    try {
      return (await current()) ? STATUS.OK : STATUS.AUTH;
    } catch {
      return STATUS.DOWN;
    }
  }
  async function status(claim: boolean, signal: AbortSignal) {
    const session = await current();
    if (!session) throw Error(ERRORS.AUTH);
    const preview = await readWelcome(
      request,
      false,
      session.refreshToken,
      signal,
    );
    if (
      !claim ||
      (preview.status !== W.ELIGIBLE && preview.status !== W.GRANTED)
    )
      return preview;
    const saved = await profile.read();
    if (saved?.useUsdc !== false)
      await profile.setWelcomeMode(
        session.refreshToken,
        false,
        signal,
        saved?.useUsdc,
      );
    if (preview.status === W.GRANTED) return preview;
    return readWelcome(request, true, session.refreshToken, signal);
  }
  async function describe(claim: boolean, signal: AbortSignal) {
    if (!enabled) return Response.json({ state: HOST.disabled });
    const models = (await list())
      .filter((entry) => entry.trial)
      .map((entry) => entry.id);
    if (!models.length && claim)
      return Response.json({}, { status: STATUS.DOWN });
    const info = await status(claim, signal);
    const available =
      info.status === W.GRANTED
        ? { remaining: info.valueUsdMicros, expires: info.expiresAt }
        : {};
    return Response.json({ state: info.status, models, ...available });
  }
  async function active(signal: AbortSignal) {
    if (!enabled || (await profile.read())?.useUsdc !== false) return false;
    const info = await status(false, signal);
    return (
      info.status === W.GRANTED &&
      info.valueUsdMicros > 0 &&
      info.expiresAt > Date.now()
    );
  }
  return { access, describe, active };
}
