import { resolve } from 'node:path';

import { DESKTOP_MAC_ENTITLEMENTS, DESKTOP_SIGNING_ENV } from './constants';

type Environment = Readonly<Record<string, string | undefined>>;

function configured<const Names extends readonly string[]>(
  settings: Environment,
  platform: string,
  required: Names,
): { [Index in keyof Names]: string } | undefined {
  const values = required.map((name) => settings[name] || '');
  if (values.every((value) => value === '')) return undefined;
  const missing = required.filter((_, index) => values[index] === '');
  if (missing.length > 0)
    throw new Error(
      `${platform} signing is partly configured; also set ${missing.join(', ')}.`,
    );
  return values as { [Index in keyof Names]: string };
}

export function macSigning(settings: Environment, root: string) {
  const values = configured(settings, 'macOS', [
    DESKTOP_SIGNING_ENV.macIdentity,
    DESKTOP_SIGNING_ENV.macNotaryKey,
    DESKTOP_SIGNING_ENV.macNotaryKeyId,
    DESKTOP_SIGNING_ENV.macNotaryIssuer,
  ]);
  if (!values) return undefined;
  const [identity, appleApiKey, appleApiKeyId, appleApiIssuer] = values;
  const entitlements = resolve(root, DESKTOP_MAC_ENTITLEMENTS);
  return {
    osxSign: {
      identity,
      optionsForFile: () => ({ hardenedRuntime: true, entitlements }),
    },
    osxNotarize: { appleApiKey, appleApiKeyId, appleApiIssuer },
  };
}
