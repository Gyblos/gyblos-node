// Validates local configuration primitives before consumers touch keys, offers or network resources.
// Validation failures use static codes and never include field contents.
import { isAddress } from '@solana/kit';

import { LOOPBACK_HOST_NAMES } from '@gyblos/config';

import {
  NODE_CONFIGURATION_LIMITS,
  type ConfigurationSetting,
  type NodeErrorCode,
} from './constants';
import { NodeError } from './errors';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function configurationObject(
  value: unknown,
  code: NodeErrorCode,
  allowedFields?: readonly string[],
) {
  if (!isRecord(value)) throw new NodeError(code);
  if (
    allowedFields &&
    Object.keys(value).some((key) => !allowedFields.includes(key))
  )
    throw new NodeError(code);
  return value;
}

export function configurationString(
  value: unknown,
  code: NodeErrorCode,
  setting?: ConfigurationSetting,
) {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > NODE_CONFIGURATION_LIMITS.stringCharacters
  )
    throw new NodeError(code, { setting });
  return value;
}

export function configurationAddress(value: unknown, code: NodeErrorCode) {
  const text = configurationString(value, code);
  if (!isAddress(text)) throw new NodeError(code);
  return text;
}

// A predicate for CLI boundaries that word their own error and never echo the value.
export function isSolanaAddress(value: unknown): boolean {
  return typeof value === 'string' && isAddress(value);
}

export function configurationNodeId(value: unknown, code: NodeErrorCode) {
  const text = configurationString(value, code);
  if (
    text.length !== NODE_CONFIGURATION_LIMITS.nodeIdHexCharacters ||
    !/^[0-9a-f]+$/.test(text)
  )
    throw new NodeError(code);
  return text;
}

function loopbackHost(hostname: string) {
  return LOOPBACK_HOST_NAMES.some((host) => host === hostname);
}

export function remotePlainHttp(text: string) {
  try {
    const url = new URL(text);
    return url.protocol === 'http:' && !loopbackHost(url.hostname);
  } catch {
    return false;
  }
}

export function configurationRpcUrl(
  value: unknown,
  code: NodeErrorCode,
  setting: ConfigurationSetting,
) {
  const text = configurationString(value, code, setting);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new NodeError(code, { setting });
  }
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && loopbackHost(url.hostname))
  )
    throw new NodeError(code, { setting });
  return text;
}

export function configurationJson(text: string, code: NodeErrorCode): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new NodeError(code);
  }
}
