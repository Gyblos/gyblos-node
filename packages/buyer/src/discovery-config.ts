// Parses opt-in HTTP discovery options; identity and endpoint bindings remain in local seller config.
// Only safe URLs and bounded pagination are accepted, never trust claims from the index.
import { LOOPBACK_HOST_NAMES } from '@gyblos/config';
import { chainForCaip2 } from '@gyblos/config/chain';
import {
  BUYER_TRANSPORT,
  buyerTransport,
  type BuyerTransport,
} from '@gyblos/config/network';
import {
  controlFail,
  controlInteger,
  controlObject,
  controlText,
} from '@gyblos/protocol/control-validation';

import { BUYER_DISCOVERY, BUYER_SELECTION } from './constants';

export interface BuyerDiscoveryConfig {
  transport?: BuyerTransport;
  baseUrl: string;
  maxPages: number;
  // Also use sellers found only in the index, never configured here: each must hold a registered
  open?: true;
  paidAuto?: true;
}
export function discoveryFeed({ transport }: BuyerDiscoveryConfig) {
  if (transport === BUYER_TRANSPORT.AUTO) return { auto: true };
  if (transport === BUYER_TRANSPORT.HTTPS) return { https: true };
  return {};
}
export function discoveryScope(
  discovery: BuyerDiscoveryConfig | undefined,
  modelId: string,
) {
  return JSON.stringify([
    discovery?.baseUrl,
    discovery?.transport ?? BUYER_TRANSPORT.IROH,
    modelId,
  ]);
}
export function withBuyerTransport<
  Config extends { discovery?: BuyerDiscoveryConfig },
>(
  config: Config,
  environment: Readonly<Record<string, string | undefined>>,
): Config {
  if (!config.discovery) return config;
  return {
    ...config,
    discovery: { ...config.discovery, transport: buyerTransport(environment) },
  };
}
export function parseBuyerDiscoveryConfig(
  value: unknown,
  network: string,
): BuyerDiscoveryConfig {
  const present =
    value !== null && typeof value === 'object'
      ? ['baseUrl', 'maxPages', 'open', 'paidAuto'].filter((key) =>
          Object.hasOwn(value, key),
        )
      : [];
  const input = controlObject(value, present);
  const baseUrl =
    input.baseUrl === undefined
      ? (chainForCaip2(network)?.discoveryUrl ?? controlFail())
      : controlText(input.baseUrl, BUYER_SELECTION.endpointCharacters);
  const url = new URL(baseUrl);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(
        url.protocol === 'http:' &&
        LOOPBACK_HOST_NAMES.some((host) => host === url.hostname)
      ))
  )
    return controlFail();
  if (input.open !== undefined && input.open !== true) return controlFail();
  if (
    input.paidAuto !== undefined &&
    (input.paidAuto !== true || input.open !== true)
  )
    return controlFail();
  return {
    baseUrl,
    ...(input.paidAuto === true && { paidAuto: true as const }),
    ...(input.open ? { open: true as const } : {}),
    maxPages:
      input.maxPages === undefined
        ? BUYER_DISCOVERY.maxPages
        : controlInteger(input.maxPages, 1, BUYER_DISCOVERY.maxPages),
  };
}
