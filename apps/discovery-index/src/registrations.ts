import { IDENTITY_LOOKUP_KINDS } from '@gyblos/core/constants';
import type { IdentityLookup } from '@gyblos/core/identity-policy';

import { decodeUtf8, parseJson } from './body';
import {
  INDEX_ERRORS,
  REGISTRATION,
  REGISTRATION_RESULTS,
  REGISTRATION_STATUS,
  type RegistrationResult,
} from './constants';
import { indexFail } from './errors';
import type { RegistrationStore } from './registration-store';

// Reads the NodeId's binding from the 8004 registry (the Worker wires readRegistryIdentity).
export interface RegistryReader {
  lookup(nodeId: string): Promise<IdentityLookup>;
}

export interface RegistrationContext {
  store: RegistrationStore;
  registry: RegistryReader;
  now: number;
  // Cloudflare's request country, when present.
  country: unknown;
}

const BODY_KEYS = ['nodeId'];

function readRequest(bytes: ArrayBuffer) {
  const code = INDEX_ERRORS.INVALID_REGISTRATION;
  const value = parseJson(decodeUtf8(bytes, code), code);
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join() !== BODY_KEYS.join()
  )
    return indexFail(code);
  const nodeId: unknown = Reflect.get(value, 'nodeId');
  if (typeof nodeId !== 'string' || !REGISTRATION.nodeId.test(nodeId))
    return indexFail(code);
  return { nodeId };
}

// The registry's owner and asset for the NodeId; a missing binding refuses, an outage is a 503.
async function chainBinding(registry: RegistryReader, nodeId: string) {
  const lookup = await registry.lookup(nodeId);
  if (lookup.kind === IDENTITY_LOOKUP_KINDS.MISSING)
    return indexFail(INDEX_ERRORS.IDENTITY_NOT_REGISTERED);
  if (
    lookup.kind !== IDENTITY_LOOKUP_KINDS.BOUND ||
    lookup.binding.nodeId !== nodeId
  )
    return indexFail(INDEX_ERRORS.UNAVAILABLE);
  return lookup.binding;
}

export async function registerSeller(
  bytes: ArrayBuffer,
  context: RegistrationContext,
): Promise<RegistrationResult> {
  const { nodeId } = readRequest(bytes);
  const { store, now } = context;
  const current = await store.status(nodeId);
  if (current === REGISTRATION_STATUS.ACTIVE)
    return REGISTRATION_RESULTS.ALREADY_ACTIVE;
  if (current === REGISTRATION_STATUS.REVOKED)
    indexFail(INDEX_ERRORS.NODE_REVOKED);
  const binding = await chainBinding(context.registry, nodeId);
  const result = await store.admit({
    nodeId,
    owner: binding.owner,
    asset: binding.asset,
    country:
      typeof context.country === 'string' &&
      REGISTRATION.country.test(context.country)
        ? context.country
        : null,
    now,
  });
  if (result === REGISTRATION_RESULTS.REVOKED)
    indexFail(INDEX_ERRORS.NODE_REVOKED);
  return result;
}
