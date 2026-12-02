import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

import {
  GATEWAY_ADDRESS_MODES,
  GATEWAY_DEFAULTS,
  GATEWAY_HEALTH,
  GATEWAY_TIMING,
} from '@gyblos/buyer/gateway-constants';
import { buyerGatewayStatus } from '@gyblos/buyer/gateway-status';
import { PROBE_OUTCOMES, probeUpstream } from '@gyblos/buyer/gateway-upstream';
import { HTTP_STATUS, LOCALHOST, ROUTES } from '@gyblos/config';

import { BUYER_GATEWAY_SERVICE } from './buyer-gateway-service-constants';
import type { ServiceProfile } from './cli-service';
import { GATEWAY_SERVICE_ENV, SERVICE_ERRORS } from './constants';
import { defaultMemoryMax, ServiceError } from './service';
import { readEnvironmentFile } from './service-environment';
import { SELLER_SERVICE_PROFILE } from './service-seller';

function port(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  if (
    !/^\d{1,5}$/.test(value) ||
    Number(value) < 1 ||
    Number(value) > GATEWAY_DEFAULTS.maxPort
  )
    throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_INVALID);
  return Number(value);
}

function gatewayServiceSettings(
  values: Readonly<Record<string, string | undefined>>,
) {
  const mode = values[GATEWAY_SERVICE_ENV.mode];
  if (
    mode !== undefined &&
    mode !== GATEWAY_ADDRESS_MODES.FORWARDED &&
    mode !== GATEWAY_ADDRESS_MODES.CLOUDFLARE
  )
    throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_INVALID);
  const origin = values[GATEWAY_SERVICE_ENV.origin];
  if (origin !== undefined) {
    try {
      const url = new URL(origin);
      if (url.protocol !== 'https:' || url.origin !== origin) throw new Error();
    } catch {
      throw new ServiceError(SERVICE_ERRORS.ENVIRONMENT_INVALID);
    }
  }
  return {
    port: port(values[GATEWAY_SERVICE_ENV.port], GATEWAY_DEFAULTS.port),
    upstreamPort: port(
      values[GATEWAY_SERVICE_ENV.upstream],
      GATEWAY_DEFAULTS.upstreamPort,
    ),
    addressMode: mode,
    origin,
  };
}

export async function managedGatewaySettings(path: string) {
  return gatewayServiceSettings((await readEnvironmentFile(path, true)) ?? {});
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
      signal: AbortSignal.timeout(GATEWAY_TIMING.probeMs),
    });
    await response.body?.cancel();
    return response.status === status;
  } catch {
    return false;
  }
}

export const GATEWAY_SERVICE_PROFILE: ServiceProfile = {
  role: BUYER_GATEWAY_SERVICE,
  hints: {
    ...SELLER_SERVICE_PROFILE.hints,
    [SERVICE_ERRORS.MEMORY_TOO_LOW]: `the gateway requires at least ${defaultMemoryMax(BUYER_GATEWAY_SERVICE)}`,
    [SERVICE_ERRORS.ROOT_REFUSED]: 'install as the account that runs the buyer',
    [SERVICE_ERRORS.ALREADY_INSTALLED]:
      'uninstall the gateway service before reinstalling it',
    [SERVICE_ERRORS.NOT_INSTALLED]:
      'run gyblos buyer gateway service install first',
    [SERVICE_ERRORS.RESTART_INCOMPLETE]:
      'wait for the gateway to finish draining and restart again',
    [SERVICE_ERRORS.COMMAND_FAILED]: 'check gyblos buyer gateway status',
    [SERVICE_ERRORS.EPHEMERAL_INSTALL]: 'install a persistent gyblos launcher',
    [SERVICE_ERRORS.OUTDATED]: 'reinstall the gateway service',
    [SERVICE_ERRORS.DOCTOR_NOT_READY]:
      'start a buyer that requires an API key, stop any foreground gateway and check the configured ports',
    [SERVICE_ERRORS.ENVIRONMENT_UNREADABLE]:
      'check that the gateway directory and private files in the Gyblos home belong to your account, have private permissions and are not symlinks',
    [SERVICE_ERRORS.ENVIRONMENT_RESERVED]:
      'the gateway environment file accepts only gateway port, upstream port, address mode and public origin',
  },
  async ready(environment) {
    const settings = gatewayServiceSettings(environment);
    return (
      (await buyerGatewayStatus(environment).catch(() => ({ running: null })))
        .running === false &&
      (await probeUpstream(settings.upstreamPort, GATEWAY_TIMING.probeMs)) ===
        PROBE_OUTCOMES.VERIFIED &&
      (await portAvailable(settings.port))
    );
  },
  async verify(values) {
    const settings = gatewayServiceSettings(values);
    const deadline = performance.now() + GATEWAY_TIMING.refusedHoldMs;
    do {
      if (
        await checkResponse(
          `http://${LOCALHOST}:${settings.port}${GATEWAY_HEALTH.path}`,
          HTTP_STATUS.ok,
          GATEWAY_HEALTH.method,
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
      await delay(GATEWAY_TIMING.refusedRetryMs);
    } while (performance.now() < deadline);
    return false;
  },
};
