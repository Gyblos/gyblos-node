import { get } from 'node:http';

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
  | { running: false }
  | {
      running: true;
      ready: boolean;
      unidentified?: true;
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
  const status = await health(state.port);
  if (status === undefined) return { running: false };
  return {
    ...state,
    running: true,
    ready:
      status === HTTP_STATUS.tooManyRequests
        ? state.ready === true
        : status === HTTP_STATUS.ok,
  };
}
