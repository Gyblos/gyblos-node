// Owns the Cloudflare D1 adapter of the enrollment storage contract (tables in migrations/0003).
import {
  REGISTRATION_RESULTS,
  REGISTRATION_STATUS,
  type RegistrationStatus,
} from './constants';
import { createD1Orm } from './d1-client';
import {
  admissionQuery,
  registeredQuery,
  registrationStatusQuery,
} from './registration-queries';
import type { RegistrationStore } from './registration-store';
import type { D1Database, D1Row } from './storage-d1';

// Storage rows are our own, but a corrupted row must fail closed (503), not be trusted.
function unexpected(): never {
  throw new TypeError('Unexpected registration row.');
}
function nullableText(value: unknown): string | null {
  return value === null || typeof value === 'string' ? value : unexpected();
}
function statusText(row: D1Row | undefined) {
  return row ? nullableText(row.status) : null;
}

export function createD1RegistrationStore(
  client: D1Database,
): RegistrationStore {
  const database = createD1Orm(client);
  async function status(nodeId: string) {
    const [row] = await registrationStatusQuery(database, nodeId);
    return statusText(row);
  }
  return {
    async admit(admission) {
      const admitted = await admissionQuery(database, admission);
      if (admitted.length === 1) return REGISTRATION_RESULTS.REGISTERED;
      const current = await status(admission.nodeId);
      if (current === REGISTRATION_STATUS.ACTIVE)
        return REGISTRATION_RESULTS.ALREADY_ACTIVE;
      if (current === REGISTRATION_STATUS.REVOKED)
        return REGISTRATION_RESULTS.REVOKED;
      return unexpected();
    },
    async status(nodeId) {
      const current = await status(nodeId);
      return current === REGISTRATION_STATUS.ACTIVE ||
        current === REGISTRATION_STATUS.REVOKED
        ? current
        : current === null
          ? null
          : unexpected();
    },
    async active(nodeId) {
      return (await status(nodeId)) === REGISTRATION_STATUS.ACTIVE;
    },
    async registered(limit) {
      const ids = async (status: RegistrationStatus) =>
        (await registeredQuery(database, status, limit)).map(
          (row) => nullableText(row.nodeId) ?? unexpected(),
        );
      const [active, revoked] = await Promise.all([
        ids(REGISTRATION_STATUS.ACTIVE),
        ids(REGISTRATION_STATUS.REVOKED),
      ]);
      return { active, revoked };
    },
  };
}
