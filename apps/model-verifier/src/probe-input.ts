import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import {
  checkPrivateDirectory,
  readPrivateFile,
} from '@gyblos/runtime/private-file';
import { WINDOWS } from '@gyblos/runtime/private-mode';
import { paymentPathsArePrivate } from '@gyblos/runtime/windows-acl';

import {
  MODEL_VERIFIER,
  MODEL_VERIFIER_CODES,
  ModelVerifierError,
  PROBE_SCREEN,
  type ModelVerifierCode,
} from './constants';
import { parseProbeProfile } from './probe-profile';

export async function readPrivateProbeJson(
  path: string,
  bytes: number,
  checkAcl:
    ((paths: readonly string[]) => Promise<boolean>) | undefined = WINDOWS
    ? paymentPathsArePrivate
    : undefined,
) {
  try {
    const absolute = resolve(path);
    const parent = dirname(absolute);
    if (
      !(await checkPrivateDirectory(parent)) ||
      (checkAcl && !(await checkAcl([parent, absolute])))
    )
      throw new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_PROBE_PROFILE);
    const data = await readPrivateFile(absolute, bytes);
    const parsed: unknown = data ? JSON.parse(data) : null;
    return parsed;
  } catch {
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_PROBE_PROFILE);
  }
}

export async function readProbeProfile(
  path: string,
  checkAcl?: (paths: readonly string[]) => Promise<boolean>,
) {
  try {
    return parseProbeProfile(
      await readPrivateProbeJson(path, PROBE_SCREEN.profileBytes, checkAcl),
    );
  } catch {
    throw new ModelVerifierError(MODEL_VERIFIER_CODES.INVALID_PROBE_PROFILE);
  }
}

export async function readPanelJson(path: string) {
  return readPrivateProbeJson(
    path,
    PROBE_SCREEN.profileBytes * PROBE_SCREEN.maxProfiles,
  );
}

export async function readVerifierJson(path: string, code: ModelVerifierCode) {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > MODEL_VERIFIER.maxSellerFileBytes)
        throw new ModelVerifierError(code);
      const bytes = Buffer.alloc(MODEL_VERIFIER.maxSellerFileBytes + 1);
      let size = 0;
      while (size < bytes.length) {
        const { bytesRead } = await file.read(bytes, size, bytes.length - size);
        if (!bytesRead) break;
        size += bytesRead;
      }
      if (size >= bytes.length) throw new ModelVerifierError(code);
      const value: unknown = JSON.parse(bytes.toString('utf8', 0, size));
      return value;
    } finally {
      await file.close();
    }
  } catch {
    throw new ModelVerifierError(code);
  }
}
