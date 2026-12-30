import { link, unlink } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

import type { HomeEnvironment } from '@gyblos/config';
import {
  BUYER_TRANSPORT,
  BUYER_TRANSPORT_ENV,
  buyerTransport,
} from '@gyblos/config/network';
import {
  buyerConfigPaths,
  readBuyerConfigFile,
  readBuyerLegacyConfigText,
  writeBuyerConfigDocument,
} from '@gyblos/node/buyer-config-file';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import {
  BuyerConfigTomlError,
  parseBuyerConfigToml,
  record,
  retiredSessionFields,
  withExhaustedChannelPolicy,
  withoutRetiredSessionFields,
} from '@gyblos/node/buyer-config-toml';
import {
  BUYER_CONFIG_TOML_CODES,
  type RetiredChannelKey,
} from '@gyblos/node/buyer-init-constants';
import { assertRoleHome } from '@gyblos/node/home';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { BUYER_SELECTION_CODES } from './constants';
import {
  BuyerSelectionError,
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from './selection-config';

export { buyerConfigPaths, writeBuyerConfigDocument };

const RETIRED = {
  [BUYER_CONFIG_TOML_CODES.CHANNEL_ID_RETIRED]:
    BUYER_SELECTION_CODES.CHANNEL_ID_RETIRED,
  [BUYER_CONFIG_TOML_CODES.TOTAL_DEPOSIT_RETIRED]:
    BUYER_SELECTION_CODES.TOTAL_DEPOSIT_RETIRED,
} as const;
function refuseConfig(error: unknown): never {
  throw new BuyerSelectionError(
    error instanceof BuyerConfigTomlError &&
      (error.code === BUYER_CONFIG_TOML_CODES.CHANNEL_ID_RETIRED ||
        error.code === BUYER_CONFIG_TOML_CODES.TOTAL_DEPOSIT_RETIRED)
      ? RETIRED[error.code]
      : BUYER_SELECTION_CODES.INVALID,
  );
}

export interface BuyerConfigReadOptions {
  repairLegacy?: (value: unknown) => unknown;
  removeRetired?: boolean;
  validate?: (value: Record<string, unknown>) => unknown;
}

type ConfigDocument = {
  path: string;
  value: Record<string, unknown>;
  removed: RetiredChannelKey[];
};

export function verifyMigratedBuyerConfig(
  source: string,
  expected: BuyerSelectionConfig,
): Record<string, unknown> {
  try {
    const value = parseBuyerConfigToml(source);
    if (!isDeepStrictEqual(parseBuyerSelectionConfig(value), expected))
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    return value;
  } catch {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
}

function defined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(defined);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value))
      if (item !== null && item !== undefined) out[key] = defined(item);
    return out;
  }
  return value;
}

function verifyPersistedLegacyConfig(source: string, value: unknown) {
  if (!isDeepStrictEqual(defined(parseBuyerConfigToml(source)), defined(value)))
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
}

function legacyRetiredFields(value: unknown): RetiredChannelKey[] {
  if (!value || typeof value !== 'object' || !('session' in value)) return [];
  return retiredSessionFields(record(value.session));
}

function legacyChannelPolicy(value: unknown, removeRetired = false): unknown {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !('session' in value)
  )
    return value;
  const session = record(value.session);
  return {
    ...value,
    session: withExhaustedChannelPolicy(
      removeRetired ? withoutRetiredSessionFields(session) : session,
    ),
  };
}

async function retireLegacyConfig(legacy: string, migrated: string) {
  try {
    await link(legacy, migrated);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'EEXIST') return;
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
  await unlink(legacy).catch(() => {});
}

async function migrateBuyerConfig(
  environment: HomeEnvironment,
  options: BuyerConfigReadOptions,
): Promise<ConfigDocument | undefined> {
  const paths = buyerConfigPaths(environment);
  const legacy = await readBuyerLegacyConfigText(paths.legacy).catch(() => {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  });
  const parse = { removeRetired: options.removeRetired };
  if (legacy === undefined)
    return readBuyerConfigFile(environment, parse).catch(refuseConfig);
  let value: unknown;
  let removed: RetiredChannelKey[] = [];
  try {
    const source: unknown = JSON.parse(legacy);
    if (options.removeRetired) removed = legacyRetiredFields(source);
    value = legacyChannelPolicy(source, options.removeRetired);
  } catch (error) {
    refuseConfig(error);
  }
  const repaired = options.repairLegacy ? options.repairLegacy(value) : value;
  const expected = parseBuyerSelectionConfig(repaired);
  const persisted = options.repairLegacy ? value : repaired;
  let migrated: Record<string, unknown>;
  try {
    const source = serializeBuyerConfigDocument(persisted);
    if (options.repairLegacy) verifyPersistedLegacyConfig(source, value);
    else verifyMigratedBuyerConfig(source, expected);
    migrated = parseBuyerConfigToml(source, parse);
  } catch {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
  await options.validate?.(migrated);
  try {
    await writeBuyerConfigDocument(paths.config, persisted, {
      exclusive: true,
    });
  } catch {
    const existing = await readBuyerConfigFile(environment, parse).catch(
      refuseConfig,
    );
    if (!existing) throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    await retireLegacyConfig(paths.legacy, paths.migrated);
    return { ...existing, removed };
  }
  const written = await readBuyerConfigFile(environment, parse).catch(
    refuseConfig,
  );
  if (!written) throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  await retireLegacyConfig(paths.legacy, paths.migrated);
  return { ...written, removed };
}

export async function readBuyerConfigDocument(
  environment: HomeEnvironment,
  options: BuyerConfigReadOptions = {},
): Promise<ConfigDocument | undefined> {
  const current = await readBuyerConfigFile(environment, {
    removeRetired: options.removeRetired,
  }).catch(refuseConfig);
  if (current) return current;
  return migrateBuyerConfig(environment, options);
}

export function buyerTransportConfig(
  config: BuyerSelectionConfig,
  environment: HomeEnvironment,
): BuyerSelectionConfig {
  const mode = transportMode(environment);
  const { discovery, sellers } = config;
  if (
    (mode === BUYER_TRANSPORT.HTTPS &&
      sellers.some(
        (seller) => !seller.httpsOrigin && (!discovery || seller.manualTrust),
      )) ||
    (mode === BUYER_TRANSPORT.IROH &&
      sellers.some((seller) => seller.httpsOrigin && !seller.irohAvailable))
  )
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  if (
    !discovery ||
    (mode === BUYER_TRANSPORT.AUTO &&
      environment[BUYER_TRANSPORT_ENV] === undefined)
  )
    return config;
  return { ...config, discovery: { ...discovery, transport: mode } };
}

function transportMode(environment: HomeEnvironment) {
  try {
    return buyerTransport(environment);
  } catch {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
}

export async function loadBuyerSelectionConfig(
  environment: HomeEnvironment,
): Promise<BuyerSelectionConfig | undefined> {
  await assertRoleHome(P2P_ROLES.BUYER, environment);
  const document = await readBuyerConfigDocument(environment);
  if (!document) return undefined;
  return buyerTransportConfig(
    parseBuyerSelectionConfig(document.value),
    environment,
  );
}
