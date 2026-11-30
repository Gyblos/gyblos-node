import { execFileSync } from 'node:child_process';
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
      continueOnError: false,
      optionsForFile: () => ({ hardenedRuntime: true, entitlements }),
    },
    osxNotarize: { appleApiKey, appleApiKeyId, appleApiIssuer },
  };
}

export function windowsSigning(settings: Environment) {
  const values = configured(settings, 'Windows', [
    DESKTOP_SIGNING_ENV.windowsStoreType,
    DESKTOP_SIGNING_ENV.windowsKeystore,
    DESKTOP_SIGNING_ENV.windowsAlias,
  ]);
  if (!values) return undefined;
  const [storetype, keystore, alias] = values;
  const secret = (option: string, name: string) =>
    settings[name] ? [option, `env:${name}`] : [];
  return (file: string) =>
    execFileSync(
      'jsign',
      [
        '--storetype',
        storetype,
        '--keystore',
        keystore,
        '--alias',
        alias,
        ...secret('--storepass', DESKTOP_SIGNING_ENV.windowsStorePass),
        ...secret('--keypass', DESKTOP_SIGNING_ENV.windowsKeyPass),
        '--tsmode',
        'RFC3161',
        file,
      ],
      { env: settings, stdio: ['ignore', 'inherit', 'inherit'] },
    );
}
