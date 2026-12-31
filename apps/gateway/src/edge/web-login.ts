import { ERRORS, GITHUB_WEB, LIMITS, SHARED, STATUS } from '../constants';
import { limitedText, parseAccounts, parseJson, record } from '../contract';
import { auth, type Scope } from './auth';
import { bindAttempt } from './consent-reference';
import { webInvitations } from './github';
import { payload, reject } from './http';
import { freeBuyers, webMember } from './shared';
import type { GatewayEnv, GatewayPorts } from './types';

export function accessOptions(bindings: GatewayEnv) {
  const devices = parseAccounts(bindings.ACCOUNTS).length;
  const open =
    bindings.OPEN_SIGNUP === SHARED.enabled && freeBuyers(bindings).length > 0;
  const web =
    (open || webInvitations(bindings).length > 0) &&
    !!bindings.GITHUB_CLIENT_ID &&
    !!bindings.GITHUB_CLIENT_SECRET;
  return {
    multiple: devices > 1,
    ...(open && { open: true }),
    ...(web && { github: true }),
    ...((web || devices === 0) && { device: devices > 0 }),
  };
}
function allowed(context: Scope) {
  if (!accessOptions(context.env).github)
    return reject(ERRORS.DENIED, STATUS.FORBIDDEN);
}
export async function startWeb(context: Scope) {
  allowed(context);
  if (Object.keys(await payload(context.req.raw)).length) return reject();
  try {
    return await auth(context.env, undefined, undefined, context).api.beginWeb({
      headers: new Headers({ origin: context.env.ORIGIN }),
      asResponse: true,
    });
  } catch {
    return reject(ERRORS.UNAVAILABLE, STATUS.DOWN);
  }
}
export async function finishWeb(context: Scope, ports: GatewayPorts) {
  const bindings = context.env;
  const failure = () => context.redirect(GITHUB_WEB.failure);
  try {
    allowed(context);
    const params = new URL(context.req.url).searchParams;
    const code = params.get('code');
    const state = params.get('state');
    if (state && state.length <= LIMITS.connectionKeyMax)
      bindAttempt(context, state);
    const issuers = params.getAll('iss');
    if (
      !state ||
      !code ||
      issuers.length > 1 ||
      (issuers.length === 1 &&
        issuers[0] !== new URL(GITHUB_WEB.authorize).origin) ||
      params.size !== 2 + issuers.length
    )
      return failure();
    const proof = await auth(bindings, undefined, ports).api.finishWeb({
      headers: new Headers({ cookie: context.req.header('cookie') ?? '' }),
      query: { state, code },
      asResponse: true,
    });
    if (!proof.ok) return failure();
    const data = parseJson(await limitedText(proof, LIMITS.console));
    if (!record(data)) return failure();
    const invited = webMember(bindings, data.id);
    if (!invited) return failure();
    const login = await auth(
      bindings,
      invited,
      undefined,
      context,
    ).api.buyerSession({
      headers: new Headers({ origin: bindings.ORIGIN }),
      asResponse: true,
    });
    if (!login.ok) return failure();
    for (const response of [proof, login]) {
      for (const line of response.headers.getSetCookie())
        context.header('set-cookie', line, { append: true });
    }
    return context.redirect('/');
  } catch {
    return failure();
  }
}
