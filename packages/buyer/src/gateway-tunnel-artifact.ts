import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import {
  chmod,
  lstat,
  mkdtemp,
  open,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

import { FILE_MODES } from '@gyblos/config';
import type { buyerTunnelLayout } from '@gyblos/config/home-gateway';
import { hasPrivateMode } from '@gyblos/runtime/private-mode';
import { ACL_VERDICTS, pathsArePrivate } from '@gyblos/runtime/windows-acl';

import {
  TUNNEL,
  TUNNEL_ASSETS,
  TUNNEL_CODES,
} from './gateway-tunnel-constants';

const TAR = { sizeStart: 124, sizeEnd: 136, header: 512 } as const;

interface Asset {
  name: string;
  digest: string;
  executableDigest?: string;
}
type Layout = ReturnType<typeof buyerTunnelLayout>;

function verify(bytes: Buffer, digest: string) {
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw new Error(TUNNEL_CODES.ACQUIRE);
  return bytes;
}

async function cached(path: string, digest: string) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  });
  if (!file) return false;
  try {
    const stat = await file.stat();
    const named = await lstat(path);
    if (
      named.isSymbolicLink() ||
      named.ino !== stat.ino ||
      named.dev !== stat.dev ||
      !hasPrivateMode(stat, FILE_MODES.privateDirectory) ||
      (process.platform === 'win32' &&
        (await pathsArePrivate([path])) !== ACL_VERDICTS.PRIVATE)
    )
      throw new Error(TUNNEL_CODES.ACQUIRE);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > TUNNEL.maxArtifact)
      throw new Error(TUNNEL_CODES.ACQUIRE);
    verify(await file.readFile(), digest);
    return true;
  } finally {
    await file.close();
  }
}

async function download(
  asset: Asset,
  signal: AbortSignal,
  request: typeof fetch,
) {
  const result = await request(
    `https://github.com/cloudflare/cloudflared/releases/download/${TUNNEL.version}/${asset.name}`,
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(TUNNEL.downloadMs)]),
    },
  );
  if (!result.ok || !result.body) throw new Error(TUNNEL_CODES.ACQUIRE);
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = result.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > TUNNEL.maxArtifact) {
        await reader.cancel();
        throw new Error(TUNNEL_CODES.ACQUIRE);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = verify(Buffer.concat(chunks, length), asset.digest);
  if (!asset.executableDigest) return bytes;
  const tar = gunzipSync(bytes, { maxOutputLength: TUNNEL.maxArtifact });
  const size = parseInt(tar.toString('ascii', TAR.sizeStart, TAR.sizeEnd), 8);
  return verify(
    tar.subarray(TAR.header, TAR.header + size),
    asset.executableDigest,
  );
}

export async function acquireConnector(layout: Layout, signal: AbortSignal) {
  const target = `${process.platform}-${process.arch}`;
  const asset: Asset | undefined = Object.entries(TUNNEL_ASSETS).find(
    ([key]) => key === target,
  )?.[1];
  if (!asset) throw new Error(TUNNEL_CODES.ACQUIRE);
  return prepareConnector(layout, signal, asset, fetch);
}

export async function prepareConnector(
  layout: Layout,
  signal: AbortSignal,
  asset: Asset,
  request: typeof fetch,
) {
  const digest = asset.executableDigest ?? asset.digest;
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(TUNNEL_CODES.ACQUIRE);
  const path = layout.executable(digest);
  if (await cached(path, digest)) return path;
  const bytes = await download(asset, signal, request);
  const staging = await mkdtemp(layout.staging);
  try {
    const file = join(staging, basename(path));
    await writeFile(file, bytes, {
      flag: 'wx',
      mode: FILE_MODES.privateDirectory,
    });
    await chmod(file, FILE_MODES.privateDirectory);
    await rename(file, path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return path;
}
