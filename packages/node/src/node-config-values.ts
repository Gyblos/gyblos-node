// Readers for values validated the same way in config.toml and in CLI flags: payout address, relay
// origin and discovery index URL, each delegating to the policy's owner. Issues never carry values.
import { isAddress } from '@solana/kit';

import {
  DISCOVERY_ERROR_CODES,
  DiscoveryError,
  validateDiscoveryBaseUrl,
} from '@gyblos/discovery-http';
import { parseHttpsOrigin } from '@gyblos/protocol/https-peer';
import { relayOrigins } from '@gyblos/transport-iroh/relay-origins';

import {
  NODE_CONFIG_ISSUE_CODES,
  SELLER_HTTPS,
  SELLER_TRANSPORT_MODES,
} from './constants';
import {
  credentialFree,
  oneOf,
  optional,
  requiredField,
  socketAddress,
  text,
  type ConfigPath,
  type ConfigTable,
  type IssueList,
} from './node-config-fields';

const HTTP = 'http:';

export interface SellerHttps {
  origin: string;
  host: string;
  port: number;
}

function secureOriginText(value: unknown, path: ConfigPath, issues: IssueList) {
  const raw = text(value, path, issues);
  if (raw === undefined) return undefined;
  const mark = issues.mark();
  const url = credentialFree(raw, path, issues);
  if (!issues.cleanSince(mark)) return undefined;
  if (url?.protocol === HTTP)
    return issues.add(NODE_CONFIG_ISSUE_CODES.INSECURE_URL, path);
  return raw;
}

function readHttpsOrigin(value: unknown, path: ConfigPath, issues: IssueList) {
  const raw = secureOriginText(value, path, issues);
  if (raw === undefined) return undefined;
  try {
    return parseHttpsOrigin(raw);
  } catch {
    return issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_URL, path);
  }
}

export function readTransportSelection(
  transport: ConfigTable,
  path: ConfigPath,
  issues: IssueList,
) {
  const mode = optional(transport, 'mode', path, (value, at) =>
    oneOf(value, Object.values(SELLER_TRANSPORT_MODES), at, issues),
  );
  if (mode && mode !== SELLER_TRANSPORT_MODES.IROH)
    return { mode, https: readHttpsTransport(transport, path, issues) };
  if (
    Object.hasOwn(transport, 'https_origin') ||
    Object.hasOwn(transport, 'https_bind')
  ) {
    if (!Object.hasOwn(transport, 'mode'))
      issues.add(NODE_CONFIG_ISSUE_CODES.MISSING_KEY, [...path, 'mode']);
    else if (mode === SELLER_TRANSPORT_MODES.IROH)
      issues.add(NODE_CONFIG_ISSUE_CODES.TRANSPORT_CONFLICT, [...path, 'mode']);
  }
  return { mode, https: undefined };
}

function readHttpsTransport(
  transport: ConfigTable,
  path: ConfigPath,
  issues: IssueList,
): SellerHttps | undefined {
  const origin = requiredField(
    transport,
    'https_origin',
    path,
    issues,
    (value, at) => readHttpsOrigin(value, at, issues),
  );
  const bind = optional(transport, 'https_bind', path, (value, at) =>
    socketAddress(value, at, issues, 1),
  );
  if (!origin) return undefined;
  if (!bind)
    return { origin, host: SELLER_HTTPS.host, port: SELLER_HTTPS.port };
  const separator = bind.lastIndexOf(':');
  const address = bind.slice(0, separator);
  const port = bind.slice(separator + 1);
  if (address.includes('%') || port.startsWith('0'))
    return issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_VALUE, [
      ...path,
      'https_bind',
    ]);
  const host = address.startsWith('[') ? address.slice(1, -1) : address;
  return { origin, host, port: Number(port) };
}

export function readAddress(
  value: unknown,
  path: ConfigPath,
  issues: IssueList,
) {
  const address = text(value, path, issues);
  if (address === undefined) return undefined;
  return isAddress(address)
    ? address
    : issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_ADDRESS, path);
}

// One relay origin, with the transport's own policy; http is reported apart from other shapes.
export function readRelayUrl(
  value: unknown,
  path: ConfigPath,
  issues: IssueList,
) {
  const raw = secureOriginText(value, path, issues);
  if (raw === undefined) return undefined;
  const [origin] = relayOrigins([raw]) ?? [];
  return origin ?? issues.add(NODE_CONFIG_ISSUE_CODES.INVALID_URL, path);
}

// The discovery adapter owns the index URL policy (https, or http on loopback); this only maps its codes.
export function readDiscoveryUrl(
  value: unknown,
  path: ConfigPath,
  issues: IssueList,
) {
  const raw = text(value, path, issues);
  if (raw === undefined) return undefined;
  const mark = issues.mark();
  credentialFree(raw, path, issues);
  if (!issues.cleanSince(mark)) return undefined;
  try {
    validateDiscoveryBaseUrl(raw);
    return raw;
  } catch (error) {
    if (!(error instanceof DiscoveryError)) throw error;
    return issues.add(
      error.code === DISCOVERY_ERROR_CODES.INSECURE_URL
        ? NODE_CONFIG_ISSUE_CODES.INSECURE_URL
        : NODE_CONFIG_ISSUE_CODES.INVALID_URL,
      path,
    );
  }
}
