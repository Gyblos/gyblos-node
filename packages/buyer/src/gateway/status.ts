import { get } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';
import type { HomeEnvironment } from '@gyblos/config/home';
import { buyerGatewayLayout } from '@gyblos/config/home-gateway';
import { readPrivateFile } from '@gyblos/runtime/private-file';

import {
  GATEWAY_HEALTH,
  GATEWAY_STARTUP_CODES,
  GATEWAY_STATE,
} from './constants';
import { BuyerGatewayStartupError } from './startup-error';
import { loopbackHost } from './upstream';

export type BuyerGatewayStatus =
  | { running: null }
  | { running: false }
  | {
      running: true;
      ready: boolean;
      unidentified?: true;
      inFlight?: number;
      draining?: boolean;
      port: number;
      upstreamPort: number;
    };

const isPort = (value: unknown): value is number =>
  Number.isSafeInteger(value) && typeof value === 'number' && value > 0;

function parseState(text: string) {
  try {
    const value: unknown = JSON.parse(text);
    if (
      value &&
      typeof value === 'object' &&
      'version' in value &&
      value.version === GATEWAY_STATE.version &&
      'port' in value &&
      isPort(value.port) &&
      'upstreamPort' in value &&
      isPort(value.upstreamPort)
    )
      return {
        snapshot:
          'instance' in value &&
          typeof value.instance === 'string' &&
          'sequence' in value &&
          typeof value.sequence === 'number' &&
          Number.isSafeInteger(value.sequence) &&
          'writtenAt' in value &&
          typeof value.writtenAt === 'number' &&
          'pid' in value &&
          isPort(value.pid) &&
          'draining' in value &&
          typeof value.draining === 'boolean' &&
          'inFlight' in value &&
          typeof value.inFlight === 'number' &&
          Number.isSafeInteger(value.inFlight) &&
          value.inFlight >= 0 &&
          'ready' in value &&
          typeof value.ready === 'boolean'
            ? {
                instance: value.instance,
                sequence: value.sequence,
                writtenAt: value.writtenAt,
                draining: value.draining,
                inFlight: value.inFlight,
                ready: value.ready,
              }
            : undefined,
        ready:
          'ready' in value && typeof value.ready === 'boolean'
            ? value.ready
            : undefined,
        port: value.port,
        upstreamPort: value.upstreamPort,
        ...('unidentified' in value && value.unidentified === true
          ? { unidentified: true as const }
          : {}),
      };
  } catch {
    return undefined;
  }
  return undefined;
}

function health(port: number) {
  return new Promise<number | undefined>((resolve) => {
    const outgoing = get({
      host: LOCALHOST,
      port,
      path: GATEWAY_HEALTH.path,
      agent: false,
      headers: { host: loopbackHost(port) },
      timeout: GATEWAY_STATE.statusMs,
    });
    outgoing.once('timeout', () => outgoing.destroy());
    outgoing.once('error', () => resolve(undefined));
    outgoing.once('response', (incoming) => {
      incoming.resume();
      incoming.once('end', () => resolve(incoming.statusCode));
      incoming.once('error', () => resolve(undefined));
    });
  });
}

export async function buyerGatewayStatus(
  environment: HomeEnvironment,
): Promise<BuyerGatewayStatus> {
  let text: string | undefined;
  try {
    text = await readPrivateFile(
      buyerGatewayLayout(environment).state,
      GATEWAY_STATE.maxBytes,
    );
  } catch {
    throw new BuyerGatewayStartupError(GATEWAY_STARTUP_CODES.STATE);
  }
  if (text === undefined) return { running: false };
  const state = parseState(text);
  if (!state) throw new BuyerGatewayStartupError(GATEWAY_STARTUP_CODES.STATE);
  const { snapshot, ready, ...endpoint } = state;
  if (snapshot) {
    const deadline = performance.now() + GATEWAY_STATE.statusMs;
    while (
      performance.now() < deadline &&
      Date.now() - snapshot.writtenAt <= GATEWAY_STATE.statusMs * 2
    ) {
      await delay(GATEWAY_STATE.pollMs);
      const next = await readPrivateFile(
        buyerGatewayLayout(environment).state,
        GATEWAY_STATE.maxBytes,
      ).catch(() => null);
      if (next === null) continue;
      if (next === undefined) return { running: false };
      const current = parseState(next);
      const live = current?.snapshot;
      if (
        live &&
        live.instance === snapshot.instance &&
        live.sequence > snapshot.sequence &&
        Math.abs(Date.now() - live.writtenAt) <= GATEWAY_STATE.statusMs
      ) {
        return {
          running: true,
          ...endpoint,
          ...(current?.unidentified ? { unidentified: true as const } : {}),
          ready: live.ready,
          draining: live.draining,
          inFlight: live.inFlight,
        };
      }
    }
    return { running: null };
  }
  const status = await health(state.port);
  if (status === undefined) return { running: false };
  return {
    ...endpoint,
    running: true,
    ready:
      status === HTTP_STATUS.tooManyRequests
        ? ready === true
        : status === HTTP_STATUS.ok,
  };
}
