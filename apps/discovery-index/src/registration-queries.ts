import { asc, eq } from 'drizzle-orm';

import { REGISTRATION_STATUS, type RegistrationStatus } from './constants';
import type { DiscoveryDatabase } from './d1-client';
import type { Admission } from './registration-store';
import { registrations } from './schema';

export function registrationStatusQuery(
  database: DiscoveryDatabase,
  nodeId: string,
) {
  return database
    .select({ status: registrations.status })
    .from(registrations)
    .where(eq(registrations.nodeId, nodeId));
}
export function registeredQuery(
  database: DiscoveryDatabase,
  status: RegistrationStatus,
  limit: number,
) {
  return database
    .select({ nodeId: registrations.nodeId })
    .from(registrations)
    .where(eq(registrations.status, status))
    .orderBy(asc(registrations.nodeId))
    .limit(limit);
}
export function setRegistrationStatusQuery(
  database: DiscoveryDatabase,
  nodeId: string,
  status: RegistrationStatus,
) {
  return database
    .update(registrations)
    .set({ status })
    .where(eq(registrations.nodeId, nodeId));
}
export function admissionQuery(
  database: DiscoveryDatabase,
  admission: Admission,
) {
  return database
    .insert(registrations)
    .values({
      nodeId: admission.nodeId,
      owner: admission.owner,
      asset: admission.asset,
      status: REGISTRATION_STATUS.ACTIVE,
      country: admission.country,
      registeredAt: admission.now,
    })
    .onConflictDoNothing({ target: registrations.nodeId })
    .returning({ nodeId: registrations.nodeId });
}
