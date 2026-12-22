import { setTimeout as delay } from 'node:timers/promises';

import type { EndpointId, SecretKey } from '@number0/iroh';

import { BUYER_AUTH_ORIGIN, BUYER_LOGIN_KEYS } from '@gyblos/config/buyer-auth';
import { boundedText } from '@gyblos/core/engine-http';
import {
  BUYER_AUTH_LIMITS as LIMIT,
  parseBuyerDeviceStart,
  parseBuyerLogout,
  parseBuyerSession,
  parseBuyerSessionResult,
  BUYER_AUTH_ROUTES as R,
  BUYER_AUTH_STATUS as S,
  signBuyerProof,
  verifiedBuyerAccessExpiry,
  type BuyerAuthKey,
  type BuyerSession,
} from '@gyblos/protocol/buyer-auth';
import type { Signer } from '@gyblos/protocol/signing';
import { DIAGNOSTIC_OUTCOMES } from '@gyblos/runtime/constants';
import {
  createDiagnostics,
  diagnosticCause,
} from '@gyblos/runtime/diagnostics';

import {
  MODEL_VERIFIER,
  MODEL_VERIFIER_AUTH_DIAGNOSTICS,
  MODEL_VERIFIER_CODES,
  ModelVerifierError,
} from './constants';

interface Login {
  keys: readonly BuyerAuthKey[];
  now: () => number;
  wait: (ms: number) => Promise<void>;
  display: (url: string, code: string) => void;
  request: (
    route: (typeof R)[keyof typeof R],
    body: Readonly<Record<string, string | boolean>>,
  ) => Promise<unknown>;
}

function refused(): never {
  throw new ModelVerifierError(MODEL_VERIFIER_CODES.AUTH_REQUIRED);
}

const terminal: Login = {
  keys: BUYER_LOGIN_KEYS,
  now: Date.now,
  wait: async (ms) => delay(ms),
  display(url, code) {
    if (!process.stderr.isTTY) return refused();
    process.stderr.write(
      `Sign in for this verification at ${url} with code ${code}\n`,
    );
  },
  async request(route, body) {
    const response = await fetch(new URL(route, BUYER_AUTH_ORIGIN), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(MODEL_VERIFIER.authTimeoutMs),
    });
    const text = await boundedText(response, LIMIT.maxBodyBytes);
    if (!response.ok) return refused();
    const value: unknown = JSON.parse(text);
    return value;
  },
};

async function authorize(node: string, login: Login, sign: Signer) {
  const start = parseBuyerDeviceStart(
    await login.request(R.START, { buyerNodeId: node }),
  );
  const end = login.now() + start.expiresIn * LIMIT.msPerSecond;
  login.display(start.verificationUri, start.userCode);
  let interval = start.interval;
  while (login.now() + interval * LIMIT.msPerSecond < end) {
    await login.wait(interval * LIMIT.msPerSecond);
    if (login.now() >= end) break;
    const result = parseBuyerSessionResult(
      await login.request(R.COMPLETE, {
        deviceToken: start.deviceToken,
        nodeProof: await signBuyerProof(
          R.COMPLETE,
          node,
          start.deviceToken,
          sign,
        ),
      }),
    );
    if (result.status === S.AUTHORIZED) return result;
    interval = result.interval;
  }
  return refused();
}

function report(
  error: unknown,
  phase: (typeof MODEL_VERIFIER_AUTH_DIAGNOSTICS.phases)[keyof typeof MODEL_VERIFIER_AUTH_DIAGNOSTICS.phases],
  code:
    | typeof MODEL_VERIFIER_CODES.AUTH_REQUIRED
    | typeof MODEL_VERIFIER_CODES.LOGOUT_FAILED,
) {
  const diagnostics = createDiagnostics({
    ...MODEL_VERIFIER_AUTH_DIAGNOSTICS,
    phases: Object.values(MODEL_VERIFIER_AUTH_DIAGNOSTICS.phases),
    codes: [
      MODEL_VERIFIER_CODES.AUTH_REQUIRED,
      MODEL_VERIFIER_CODES.LOGOUT_FAILED,
    ],
    sink: (record) => console.error(JSON.stringify(record)),
  }).start();
  diagnostics.report({
    phase,
    code,
    cause: diagnosticCause(error),
    outcome:
      code === MODEL_VERIFIER_CODES.LOGOUT_FAILED
        ? DIAGNOSTIC_OUTCOMES.CLEANUP_FAILURE
        : DIAGNOSTIC_OUTCOMES.FAILURE,
  });
}

export function verifierAccess(
  endpoint: { id(): Pick<EndpointId, 'toString'>; secretKey(): SecretKey },
  login: Login = terminal,
) {
  const node = endpoint.id().toString();
  const sign: Signer = async (bytes) => {
    const signature = endpoint.secretKey().sign([...bytes]);
    return Uint8Array.from(signature.toBytes());
  };
  let session: BuyerSession | undefined;
  let closed = false;
  return {
    async token() {
      try {
        if (closed) return refused();
        if (!session) {
          if (login === terminal && !process.stderr.isTTY) return refused();
          session = await authorize(node, login, sign);
        } else if (
          session.expiresAt <=
          login.now() + MODEL_VERIFIER.authTimeoutMs
        ) {
          const { refreshToken } = session;
          const nodeProof = await signBuyerProof(
            R.REFRESH,
            node,
            refreshToken,
            sign,
          );
          const next = parseBuyerSession(
            await login.request(R.REFRESH, { refreshToken, nodeProof }),
          );
          const account = session.accountId;
          session = next;
          if (next.accountId !== account) return refused();
        }
        const now = login.now();
        if (
          session.refreshExpiresAt <= now ||
          (await verifiedBuyerAccessExpiry(
            session.accessToken,
            node,
            login.keys,
            now,
          )) !== session.expiresAt
        )
          return refused();
        return session.accessToken;
      } catch (error) {
        report(
          error,
          MODEL_VERIFIER_AUTH_DIAGNOSTICS.phases.access,
          MODEL_VERIFIER_CODES.AUTH_REQUIRED,
        );
        closed = true;
        return refused();
      }
    },
    async close() {
      closed = true;
      const current = session;
      session = undefined;
      if (!current) return;
      try {
        parseBuyerLogout(
          await login.request(R.LOGOUT, {
            refreshToken: current.refreshToken,
            all: false,
          }),
        );
      } catch (error) {
        report(
          error,
          MODEL_VERIFIER_AUTH_DIAGNOSTICS.phases.logout,
          MODEL_VERIFIER_CODES.LOGOUT_FAILED,
        );
      }
    },
  };
}
