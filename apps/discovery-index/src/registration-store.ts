import {
  REGISTRATION_RESULTS,
  REGISTRATION_STATUS,
  type RegistrationResult,
  type RegistrationStatus,
} from './constants';

export interface Admission {
  nodeId: string;
  owner: string;
  asset: string;
  country: string | null;
  now: number;
}

export interface RegistrationStore {
  admit(admission: Admission): Promise<RegistrationResult>;
  status(nodeId: string): Promise<RegistrationStatus | null>;
  // Whether the NodeId may publish.
  active(nodeId: string): Promise<boolean>;
  // Registered NodeIds by status, at most `limit` of each, ordered by NodeId, for GET /v1/network.
  registered(limit: number): Promise<{ active: string[]; revoked: string[] }>;
}

interface MemoryRegistration {
  owner: string;
  asset: string;
  status: RegistrationStatus;
  country: string | null;
  registeredAt: number;
}

// Same semantics as the D1 adapter, in process memory. `setStatus` mirrors the operator's SQL.
export function createMemoryRegistrationStore(): RegistrationStore & {
  setStatus(nodeId: string, status: RegistrationStatus): void;
} {
  const registrations = new Map<string, MemoryRegistration>();
  return {
    async admit(admission) {
      const existing = registrations.get(admission.nodeId);
      if (existing)
        return existing.status === REGISTRATION_STATUS.ACTIVE
          ? REGISTRATION_RESULTS.ALREADY_ACTIVE
          : REGISTRATION_RESULTS.REVOKED;
      registrations.set(admission.nodeId, {
        owner: admission.owner,
        asset: admission.asset,
        status: REGISTRATION_STATUS.ACTIVE,
        country: admission.country,
        registeredAt: admission.now,
      });
      return REGISTRATION_RESULTS.REGISTERED;
    },
    async status(nodeId) {
      return registrations.get(nodeId)?.status ?? null;
    },
    async active(nodeId) {
      return registrations.get(nodeId)?.status === REGISTRATION_STATUS.ACTIVE;
    },
    async registered(limit) {
      const ids = (status: RegistrationStatus) =>
        [...registrations]
          .filter(([, registration]) => registration.status === status)
          .map(([nodeId]) => nodeId)
          .sort()
          .slice(0, limit);
      return {
        active: ids(REGISTRATION_STATUS.ACTIVE),
        revoked: ids(REGISTRATION_STATUS.REVOKED),
      };
    },
    setStatus(nodeId, status) {
      const registration = registrations.get(nodeId);
      if (registration) registration.status = status;
    },
  };
}
