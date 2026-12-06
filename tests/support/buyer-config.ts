import { readFile, writeFile } from 'node:fs/promises';

import {
  parseBuyerConfigTomlDocument,
  serializeBuyerConfig,
} from '@gyblos/buyer/buyer-config-file';
import { FILE_MODES } from '@gyblos/config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';

export async function readBuyerConfig<T = Record<string, unknown>>(
  path: string,
): Promise<T> {
  return parseBuyerConfigTomlDocument(await readFile(path, 'utf8')) as T;
}

export async function writeBuyerConfig(path: string, value: unknown) {
  await writeFile(path, serializeBuyerConfig(value), {
    mode: FILE_MODES.privateFile,
  });
}

export async function writeBuyerConfigRaw(path: string, value: unknown) {
  await writeFile(path, serializeBuyerConfigDocument(value), {
    mode: FILE_MODES.privateFile,
  });
}
