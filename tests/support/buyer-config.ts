import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES, type HomeEnvironment } from '@gyblos/config';
import { buyerConfigPaths } from '@gyblos/node/buyer-config-file';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';

export async function readBuyerConfig<T = Record<string, unknown>>(
  path: string,
): Promise<T> {
  return parseBuyerConfigToml(await readFile(path, 'utf8')) as T;
}

export async function writeBuyerConfig(path: string, value: unknown) {
  parseBuyerSelectionConfig(value);
  await writeFile(path, serializeBuyerConfigDocument(value), {
    mode: FILE_MODES.privateFile,
  });
}

export async function writeBuyerConfigRaw(path: string, value: unknown) {
  await writeFile(path, serializeBuyerConfigDocument(value), {
    mode: FILE_MODES.privateFile,
  });
}

export async function saveBuyerSettingsFile(environment: HomeEnvironment) {
  const { config } = buyerConfigPaths(environment);
  await mkdir(dirname(config), {
    recursive: true,
    mode: FILE_MODES.privateDirectory,
  });
  await writeFile(config, '', { mode: FILE_MODES.privateFile });
}
