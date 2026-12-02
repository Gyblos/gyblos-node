import { isIPv4, isIPv6 } from 'node:net';

import {
  GATEWAY_TUNNEL_NOTICE,
  GATEWAY_EXPOSURE_MODE as MODE,
  PRIVATE_IPV4_RANGES,
  GATEWAY_SCOPE as SCOPE,
} from './gateway/constants';

type Scope = (typeof SCOPE)[keyof typeof SCOPE];

export interface GatewayExposureConfig {
  listenHost: string;
  publicUrl?: string;
  tunnelActive?: boolean;
  serviceInstalled?: boolean;
  facts: { platform: NodeJS.Platform; systemd: boolean; container: boolean };
}

const HEX_DIGITS_PER_GROUP = 4;

function ipv4Scope(host: string): Scope {
  if (host.startsWith('127.')) return SCOPE.LOOPBACK;
  if (host === '0.0.0.0') return SCOPE.ANY;
  const [first, second = 0] = host.split('.').map(Number);
  const privateRange = PRIVATE_IPV4_RANGES.some(
    ([prefix, low, high]) =>
      first === prefix && second >= low && second <= high,
  );
  return privateRange ? SCOPE.PRIVATE : SCOPE.PUBLIC;
}

export function addressScope(value: string): Scope {
  const host = value
    .trim()
    .toLowerCase()
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/\.$/, '');
  if (isIPv4(host)) return ipv4Scope(host);
  if (isIPv6(host)) {
    const canonical = new URL(
      'http://[' + host.split('%')[0] + ']',
    ).hostname.slice(1, -1);
    if (canonical === '::1') return SCOPE.LOOPBACK;
    if (canonical === '::') return SCOPE.ANY;
    const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
    if (mapped) {
      const bytes = Buffer.from(
        mapped[1]!.padStart(HEX_DIGITS_PER_GROUP, '0') +
          mapped[2]!.padStart(HEX_DIGITS_PER_GROUP, '0'),
        'hex',
      );
      return ipv4Scope(bytes.join('.'));
    }
    return /^(f[cd]|fe[89ab])/.test(canonical) ? SCOPE.PRIVATE : SCOPE.PUBLIC;
  }
  if (host === 'localhost' || host.endsWith('.localhost'))
    return SCOPE.LOOPBACK;
  return !host.includes('.') ||
    /(?:^|\.)(local|lan|internal|home\.arpa)$/.test(host)
    ? SCOPE.PRIVATE
    : SCOPE.NAME;
}

function publicEndpoint(value: string | undefined) {
  if (!value || !URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === 'https:' || url.protocol === 'http:'
    ? url
    : undefined;
}

export function gatewayExposure(config: GatewayExposureConfig) {
  const scope = addressScope(config.listenHost);
  const endpoint = publicEndpoint(config.publicUrl);
  const endpointScope = endpoint && addressScope(endpoint.hostname);
  const publicEndpointConfigured =
    endpointScope === SCOPE.NAME || endpointScope === SCOPE.PUBLIC;
  const front = config.tunnelActive || config.publicUrl !== undefined;
  const personalComputer =
    config.facts.platform === 'darwin' ||
    config.facts.platform === 'win32' ||
    (config.facts.platform === 'linux' &&
      !config.facts.systemd &&
      !config.facts.container);
  const mode =
    front ||
    scope === SCOPE.ANY ||
    scope === SCOPE.PUBLIC ||
    scope === SCOPE.NAME
      ? MODE.PUBLIC
      : scope === SCOPE.LOOPBACK
        ? MODE.LOCAL
        : MODE.LAN;
  const reasons: string[] = [];
  let reachableFromInternet: boolean | null = null;
  if (mode === MODE.LOCAL) {
    reachableFromInternet = false;
    reasons.push('Only the loopback listener is configured.');
  } else {
    if (scope === SCOPE.ANY)
      reasons.push(
        'The listener accepts connections on all interfaces, including any public interface. Firewall and routing rules are unknown.',
      );
    else if (scope !== SCOPE.LOOPBACK)
      reasons.push(
        'The listener accepts connections beyond loopback. Firewall and routing rules are unknown.',
      );
    if (config.publicUrl !== undefined && !endpoint)
      reasons.push('The configured public URL is invalid.');
    if (endpointScope === SCOPE.LOOPBACK || endpointScope === SCOPE.ANY)
      reasons.push(
        'The public URL points at this computer and cannot address it from another computer.',
      );
    if (endpointScope === SCOPE.PRIVATE)
      reasons.push('The public URL uses a private address or name.');
    if (config.tunnelActive) {
      reachableFromInternet = true;
      reasons.push(GATEWAY_TUNNEL_NOTICE);
      reasons.push(
        publicEndpointConfigured
          ? 'An active tunnel has a public URL.'
          : 'The active tunnel has no usable public URL configured.',
      );
    } else if (publicEndpointConfigured)
      reasons.push(
        'A public URL is configured. Its route to the listener is unknown.',
      );
    if (endpoint?.protocol === 'http:' || scope !== SCOPE.LOOPBACK)
      reasons.push('plain HTTP: API keys cross the network unencrypted');
    if (config.serviceInstalled)
      reasons.push('A gateway service is installed on this computer.');
    if (personalComputer)
      reasons.push(
        'keys work only while this computer is on, awake and online',
      );
  }
  return {
    mode,
    listenHost: config.listenHost,
    ...(endpoint && { publicUrl: endpoint.origin }),
    reachableFromInternet,
    personalComputer,
    reasons,
  };
}
