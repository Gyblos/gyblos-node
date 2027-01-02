import { createAuthEndpoint } from 'better-auth/api';
import {
  createAuthorizationURL,
  generateState,
  parseState,
} from 'better-auth/oauth2';
import { z } from 'zod';

import {
  ERRORS,
  GITHUB_WEB as GITHUB,
  JSON_TYPE,
  LIMITS,
  PATHS,
  STATUS,
  TOKEN_PREFIX,
} from '../constants';
import { limitedText, parseInvitations, parseJson, record } from '../contract';
import { promotionSlots, publicAccess, webMember } from './shared';
import type { GatewayEnv, GatewayPorts } from './types';

const parameters = z.strictObject({
  state: z.string().min(1).max(LIMITS.connectionKeyMax),
  code: z
    .string()
    .min(1)
    .max(LIMITS.connectionKeyMax)
    .regex(/^[a-zA-Z0-9_.~-]+$/),
});
export function webInvitations(bindings: GatewayEnv) {
  return parseInvitations(bindings.ACCOUNTS).filter(
    (item) => 'managedOnly' in item,
  );
}
function client(bindings: GatewayEnv) {
  const {
    GITHUB_CLIENT_ID: clientId,
    GITHUB_CLIENT_SECRET: clientSecret,
    ORIGIN: origin,
  } = bindings;
  if (
    !clientId ||
    !clientSecret ||
    !/^[A-Za-z0-9_.-]+$/.test(clientId) ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin ||
    (!webInvitations(bindings).length && !publicAccess(bindings))
  )
    throw Error(ERRORS.CONFIG);
  return { clientId, clientSecret, redirectURI: origin + PATHS.githubCallback };
}
async function json(ports: GatewayPorts, request: Request) {
  const reply = await ports.upstream(request);
  const data = parseJson(await limitedText(reply, LIMITS.body));
  if (reply.status !== STATUS.OK || reply.redirected || !record(data))
    throw Error(ERRORS.LOGIN);
  return data;
}
async function identity(
  bindings: GatewayEnv,
  ports: GatewayPorts,
  code: string,
  verifier: string,
) {
  const { clientId, clientSecret, redirectURI } = client(bindings);
  const signal = AbortSignal.timeout(LIMITS.metadataTimeout);
  const proof = await json(
    ports,
    new Request(GITHUB.exchange, {
      method: 'POST',
      signal,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: { accept: JSON_TYPE },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectURI,
        code,
        code_verifier: verifier,
      }),
    }),
  );
  const { access_token: token, scope, token_type: type } = proof;
  if (
    proof.error !== undefined ||
    typeof token !== 'string' ||
    !/^[!-~]+$/.test(token) ||
    token.length > LIMITS.connectionKeyMax ||
    type !== 'bearer' ||
    scope !== ''
  )
    throw Error(ERRORS.LOGIN);
  const profile = await json(
    ports,
    new Request(GITHUB.profile, {
      signal,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      headers: {
        accept: 'application/vnd.github+json',
        authorization: TOKEN_PREFIX + token,
        'user-agent': 'gyblos-gateway',
      },
    }),
  );
  if (
    typeof profile.id !== 'number' ||
    !Number.isSafeInteger(profile.id) ||
    profile.id <= 0
  )
    throw Error(ERRORS.LOGIN);
  const member = await webMember(bindings, String(profile.id));
  if (!member) throw Error(ERRORS.DENIED);
  if (
    'shared' in member &&
    promotionSlots(bindings).length &&
    typeof profile.created_at === 'string'
  ) {
    const created = Date.parse(profile.created_at);
    if (Number.isSafeInteger(created) && created > 0 && created <= Date.now())
      await bindings.DB.prepare(
        'INSERT INTO promotion_members (github_id,created_at) VALUES (?,?) ON CONFLICT(github_id) DO NOTHING',
      )
        .bind(member.id, created)
        .run();
  }
  return member.id;
}

export function githubEndpoints(
  bindings: GatewayEnv,
  ports?: GatewayPorts,
  started?: (state: string) => void,
) {
  return {
    beginWeb: createAuthEndpoint(
      '/github/start',
      { method: 'POST' },
      async (ctx) => {
        const { clientId, redirectURI } = client(bindings);
        const { state, codeVerifier } = await generateState(ctx);
        const url = await createAuthorizationURL({
          id: GITHUB.name,
          options: { clientId },
          authorizationEndpoint: GITHUB.authorize,
          redirectURI,
          state,
          codeVerifier,
        });
        started?.(state);
        return ctx.json({ url: url.href });
      },
    ),
    finishWeb: createAuthEndpoint(
      '/github/callback',
      { method: 'GET', query: parameters },
      async (ctx) => {
        if (!ports) throw Error(ERRORS.AUTH);
        const { codeVerifier } = await parseState(ctx);
        const id = await identity(
          bindings,
          ports,
          ctx.query.code,
          codeVerifier,
        );
        return ctx.json({ id });
      },
    ),
  };
}
