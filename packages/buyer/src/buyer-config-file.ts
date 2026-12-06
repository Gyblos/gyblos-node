import { link, unlink } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';

import type { HomeEnvironment } from '@gyblos/config';
import {
  buyerConfigPaths,
  readBuyerConfigFile,
  readBuyerLegacyConfigText,
  writeBuyerConfigDocument,
} from '@gyblos/node/buyer-config-file';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { assertRoleHome } from '@gyblos/node/home';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { BUYER_SELECTION_CODES } from './constants';
import {
  BuyerSelectionError,
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from './selection-config';

export { buyerConfigPaths, writeBuyerConfigDocument };

export interface BuyerConfigReadOptions {
  repairLegacy?: (value: unknown) => unknown;
}

type ConfigDocument = { path: string; value: Record<string, unknown> };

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
  if (legacy === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(legacy);
  } catch {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
  const repaired = options.repairLegacy ? options.repairLegacy(value) : value;
  const expected = parseBuyerSelectionConfig(repaired);
  try {
    verifyMigratedBuyerConfig(serializeBuyerConfigDocument(repaired), expected);
  } catch {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
  try {
    await writeBuyerConfigDocument(paths.config, repaired, { exclusive: true });
  } catch {
    const existing = await readBuyerConfigFile(environment).catch(() => {
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    });
    if (!existing) throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    await retireLegacyConfig(paths.legacy, paths.migrated);
    return existing;
  }
  const written = await readBuyerConfigFile(environment).catch(() => {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  });
  if (!written) throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  await retireLegacyConfig(paths.legacy, paths.migrated);
  return written;
}

export async function readBuyerConfigDocument(
  environment: HomeEnvironment,
  options: BuyerConfigReadOptions = {},
): Promise<ConfigDocument | undefined> {
  const current = await readBuyerConfigFile(environment).catch(() => {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  });
  if (current) return current;
  return migrateBuyerConfig(environment, options);
}

export async function loadBuyerSelectionConfig(
  environment: HomeEnvironment,
): Promise<BuyerSelectionConfig | undefined> {
  await assertRoleHome(P2P_ROLES.BUYER, environment);
  const document = await readBuyerConfigDocument(environment);
  if (!document) return undefined;
  return parseBuyerSelectionConfig(document.value);
}
