import { lstat, rename } from 'node:fs/promises';

import type { HomeEnvironment } from '@gyblos/config';
import {
  buyerConfigPaths,
  readBuyerConfigFile,
  readBuyerConfigText,
  writeBuyerConfigDocument,
} from '@gyblos/node/buyer-config-file';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import {
  BuyerConfigTomlError,
  parseBuyerConfigToml,
} from '@gyblos/node/buyer-config-toml';
import { assertRoleHome } from '@gyblos/node/home';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { BUYER_SELECTION_CODES } from './constants';
import {
  BuyerSelectionError,
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from './selection-config';

export { buyerConfigPaths, writeBuyerConfigDocument };

export function parseBuyerConfigTomlDocument<T = Record<string, unknown>>(
  source: string,
): T {
  let value: Record<string, unknown>;
  try {
    value = parseBuyerConfigToml(source);
  } catch (error) {
    if (error instanceof BuyerConfigTomlError)
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    throw error;
  }
  parseBuyerSelectionConfig(value);
  return value as T;
}

export function serializeBuyerConfig(value: unknown): string {
  parseBuyerSelectionConfig(value);
  return serializeBuyerConfigDocument(value);
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function readBuyerConfigDocument(
  environment: HomeEnvironment,
): Promise<{ path: string; value: Record<string, unknown> } | undefined> {
  const paths = buyerConfigPaths(environment);
  const current = await readBuyerConfigFile(environment).catch((error) => {
    if (error instanceof BuyerConfigTomlError)
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
    throw error;
  });
  if (current) return current;
  const legacy = await readBuyerConfigText(paths.legacy).catch(() => {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  });
  if (legacy === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(legacy);
  } catch {
    throw new BuyerSelectionError(BUYER_SELECTION_CODES.INVALID);
  }
  parseBuyerSelectionConfig(value);
  await writeBuyerConfigDocument(paths.config, value);
  if (!(await pathExists(paths.migrated)))
    await rename(paths.legacy, paths.migrated);
  return { path: paths.config, value: value as Record<string, unknown> };
}

export async function loadBuyerSelectionConfig(
  environment: HomeEnvironment,
): Promise<BuyerSelectionConfig | undefined> {
  await assertRoleHome(P2P_ROLES.BUYER, environment);
  const document = await readBuyerConfigDocument(environment);
  if (!document) return undefined;
  return parseBuyerSelectionConfig(document.value);
}
