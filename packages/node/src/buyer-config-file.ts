import { lstat, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  readPrivateFile,
  tryAcquireProcessLock,
  writePrivateFile,
  type ProcessLock,
} from '@gyblos/runtime/private-file';
import {
  finishPrivatePublication,
  publishedTwice,
} from '@gyblos/runtime/private-file-publication';

import { serializeBuyerConfigDocument } from './buyer-config-serialize';
import {
  BuyerConfigTomlError,
  parseBuyerConfigTomlDocument,
  type BuyerConfigParseOptions,
} from './buyer-config-toml';
import {
  BUYER_SELECTION_FILE,
  type RetiredChannelKey,
} from './buyer-init-constants';

export function buyerConfigPaths(environment: HomeEnvironment) {
  return {
    config: rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerConfig),
    legacy: rolePathIn(
      environment,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerSelectionLegacy,
    ),
    migrated: rolePathIn(
      environment,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerSelectionMigrated,
    ),
  };
}

async function readBuyerConfigText(path: string): Promise<string | undefined> {
  try {
    return await readPrivateFile(path, BUYER_SELECTION_FILE.maxBytes);
  } catch {
    throw new BuyerConfigTomlError();
  }
}

export async function readBuyerLegacyConfigText(
  path: string,
): Promise<string | undefined> {
  try {
    const info = await lstat(path);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.size > BUYER_SELECTION_FILE.maxBytes
    )
      throw new BuyerConfigTomlError();
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

export interface BuyerConfigDocument {
  path: string;
  value: Record<string, unknown>;
  removed: RetiredChannelKey[];
}

export async function readBuyerConfigFile(
  environment: HomeEnvironment,
  options: BuyerConfigParseOptions = {},
): Promise<BuyerConfigDocument | undefined> {
  const paths = buyerConfigPaths(environment);
  const text = await readBuyerConfigText(paths.config);
  if (text === undefined) return undefined;
  return {
    path: paths.config,
    ...parseBuyerConfigTomlDocument(text, options),
  };
}

export async function writeBuyerConfigDocument(
  path: string,
  value: unknown,
  options: { exclusive?: boolean } = {},
): Promise<void> {
  await writePrivateFile(
    path,
    serializeBuyerConfigDocument(value),
    BUYER_SELECTION_FILE.maxBytes,
    options,
  );
}

const configLock = (environment: HomeEnvironment) =>
  rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.buyerInitLock);

export async function finishBuyerConfig(
  environment: HomeEnvironment,
  held: ProcessLock,
): Promise<void> {
  const { config } = buyerConfigPaths(environment);
  await finishPrivatePublication(
    {
      directory: dirname(config),
      state: config,
      lock: configLock(environment),
    },
    held,
  ).catch(() => undefined);
}

export async function repairBuyerConfig(
  environment: HomeEnvironment,
): Promise<void> {
  try {
    if (!(await publishedTwice(buyerConfigPaths(environment).config))) return;
    const held = await tryAcquireProcessLock(configLock(environment));
    if (!held) return;
    try {
      await finishBuyerConfig(environment, held);
    } finally {
      await held.release();
    }
  } catch {
    return;
  }
}
