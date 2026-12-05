import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import {
  PORTAL_ADDRESS_MODES,
  PORTAL_DEFAULTS,
  PORTAL_HEALTH,
  PORTAL_TIMING,
} from '@gyblos/buyer/portal-constants';
import { buyerPortalStatus } from '@gyblos/buyer/portal-status';
import { PROBE_OUTCOMES, probeUpstream } from '@gyblos/buyer/portal-upstream';
import { HTTP_STATUS, LOCALHOST, ROUTES } from '@gyblos/config';

import { BUYER_PORTAL_SERVICE } from './buyer-portal-service-constants';
import type { ServiceProfile } from './cli-service';
import { PORTAL_SERVICE_ENV, SERVICE_ERRORS } from './constants';
import { defaultMemoryMax, ServiceError } from './service';
import { readEnvironmentFile } from './service-environment';
import { SELLER_SERVICE_PROFILE } from './service-seller';

function port(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  if (
    !/^\d{1,5}$/.test(value) ||
    Number(value) < 1 ||
    Number(value) > PORTAL_DEFAULTS.maxPort
  )
    throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_INVALID);
  return Number(value);
}

function portalServiceSettings(
  values: Readonly<Record<string, string | undefined>>,
) {
  const mode = values[PORTAL_SERVICE_ENV.mode];
  if (
    mode !== undefined &&
    mode !== PORTAL_ADDRESS_MODES.FORWARDED &&
    mode !== PORTAL_ADDRESS_MODES.CLOUDFLARE
  )
    throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_INVALID);
  const origin = values[PORTAL_SERVICE_ENV.origin];
  if (origin !== undefined) {
    try {
      const url = new URL(origin);
      if (url.protocol !== 'https:' || url.origin !== origin) throw new Error();
    } catch {
      throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_INVALID);
    }
  }
  return {
    port: port(values[PORTAL_SERVICE_ENV.port], PORTAL_DEFAULTS.port),
    upstreamPort: port(
      values[PORTAL_SERVICE_ENV.upstream],
      PORTAL_DEFAULTS.upstreamPort,
    ),
    addressMode: mode,
    origin,
  };
}

export async function managedPortalSettings(path: string) {
  return portalServiceSettings((await readEnvironmentFile(path, true)) ?? {});
}

function portAvailable(port: number) {
  return new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, LOCALHOST, () =>
      server.close((error) => resolve(!error)),
    );
  });
}

async function checkResponse(url: string, status: number, method: string) {
  try {
    const response = await fetch(url, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(PORTAL_TIMING.probeMs),
    });
    await response.body?.cancel();
    return response.status === status;
  } catch {
    return false;
  }
}

export const PORTAL_SERVICE_PROFILE: ServiceProfile = {
  role: BUYER_PORTAL_SERVICE,
  hints: {
    ...SELLER_SERVICE_PROFILE.hints,
    [SERVICE_ERRORS.MEMORY_TOO_LOW]: `the portal requires at least ${defaultMemoryMax(BUYER_PORTAL_SERVICE)}`,
    [SERVICE_ERRORS.ROOT_REFUSED]: 'install as the account that runs the buyer',
    [SERVICE_ERRORS.ALREADY_INSTALLED]:
      'uninstall the portal service before reinstalling it',
    [SERVICE_ERRORS.NOT_INSTALLED]:
      'run gyblos buyer portal service install first',
    [SERVICE_ERRORS.RESTART_INCOMPLETE]:
      'wait for the portal to finish draining and restart again',
    [SERVICE_ERRORS.COMMAND_FAILED]: 'check gyblos buyer portal status',
    [SERVICE_ERRORS.EPHEMERAL_INSTALL]: 'install a persistent gyblos launcher',
    [SERVICE_ERRORS.OUTDATED]: 'reinstall the portal service',
    [SERVICE_ERRORS.DOCTOR_NOT_READY]:
      'start a buyer that requires an API key, stop any foreground portal and check the configured ports',
    [SERVICE_ERRORS.ENVIRONMENT_UNREADABLE]:
      'check that the portal directory and private files in the Gyblos home belong to your account, have private permissions and are not symlinks',
    [SERVICE_ERRORS.ENVIRONMENT_RESERVED]:
      'the portal environment file accepts only portal port, upstream port, address mode and public origin',
  },
  async ready(environment) {
    const settings = portalServiceSettings(environment);
    return (
      (await buyerPortalStatus(environment).catch(() => ({ running: null })))
        .running === false &&
      (await probeUpstream(settings.upstreamPort, PORTAL_TIMING.probeMs)) ===
        PROBE_OUTCOMES.VERIFIED &&
      (await portAvailable(settings.port))
    );
  },
  async verify(values) {
    const settings = portalServiceSettings(values);
    const deadline = performance.now() + PORTAL_TIMING.refusedHoldMs;
    do {
      if (
        await checkResponse(
          `http://${LOCALHOST}:${settings.port}${PORTAL_HEALTH.path}`,
          HTTP_STATUS.ok,
          PORTAL_HEALTH.method,
        )
      )
        return (
          settings.origin === undefined ||
          checkResponse(
            settings.origin + ROUTES.inference,
            HTTP_STATUS.unauthorized,
            'POST',
          )
        );
      await delay(PORTAL_TIMING.refusedRetryMs);
    } while (performance.now() < deadline);
    return false;
  },
};
