import type { Signer } from '@gyblos/protocol/signing';
import { binding, isDatabase, isLimiter } from '@gyblos/worker/bindings';

import { createCreditsApp } from './app';
import { parseCreditConfig } from './config';
import {
  CREDIT_BINDINGS,
  CREDIT_CODES,
  CREDIT_STATUS,
  HEX_RADIX,
} from './constants';
import { createD1Orm } from './d1-client';
import type { CreditsDeps } from './deps';

function vars(bindings: unknown): Record<string, unknown> {
  return bindings && typeof bindings === 'object'
    ? (bindings as Record<string, unknown>)
    : {};
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(HEX_RADIX).padStart(2, '0'),
  ).join('');
}

async function grantSigner(secret: unknown): Promise<Signer | null> {
  if (typeof secret !== 'string' || secret === '') return null;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(secret), (character) => character.charCodeAt(0)),
    { name: 'Ed25519' },
    false,
    ['sign'],
  );
  return async (bytes) =>
    new Uint8Array(await crypto.subtle.sign('Ed25519', key, bytes));
}

export async function dependenciesFor(bindings: unknown): Promise<CreditsDeps> {
  const database = binding(bindings, CREDIT_BINDINGS.DATABASE);
  const ip = binding(bindings, CREDIT_BINDINGS.IP_LIMITER);
  const grant = binding(bindings, CREDIT_BINDINGS.GRANT_LIMITER);
  return {
    config: parseCreditConfig(vars(bindings)),
    database: isDatabase(database) ? createD1Orm(database) : null,
    signer: await grantSigner(
      binding(bindings, CREDIT_BINDINGS.GRANT_PRIVATE_KEY),
    ),
    github: (url, init) => fetch(url, init),
    limiters: {
      ip: isLimiter(ip) ? ip : null,
      grant: isLimiter(grant) ? grant : null,
    },
    now: () => Date.now(),
    randomHex,
  };
}

export default {
  async fetch(request: Request, bindings: unknown): Promise<Response> {
    let deps: CreditsDeps;
    try {
      deps = await dependenciesFor(bindings);
    } catch {
      return Response.json(
        { error: CREDIT_CODES.UNAVAILABLE },
        { status: CREDIT_STATUS.SERVICE_UNAVAILABLE },
      );
    }
    return createCreditsApp(deps).fetch(request);
  },
};
