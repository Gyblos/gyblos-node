import { setTimeout as delay } from 'node:timers/promises';

import type { buyerTunnelLayout } from '@gyblos/config/home-gateway';
import {
  checkPrivateDirectory,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';
import { ACL_VERDICTS, pathsArePrivate } from '@gyblos/runtime/windows-acl';

import { TUNNEL, TUNNEL_CODES } from './gateway-tunnel-constants';

export type TunnelLayout = ReturnType<typeof buyerTunnelLayout>;

export function httpsOrigin(raw: unknown) {
  if (typeof raw !== 'string') return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && raw === url.origin) return raw;
  } catch {
    return undefined;
  }
  return undefined;
}

export async function readTunnelFile(
  layout: TunnelLayout,
  path: string,
  max: number,
) {
  if (!(await checkPrivateDirectory(layout.root))) return undefined;
  if (
    process.platform === 'win32' &&
    (await pathsArePrivate([layout.root])) !== ACL_VERDICTS.PRIVATE
  )
    throw new Error(TUNNEL_CODES.STATE);
  const text = await readPrivateFile(path, max);
  if (
    text !== undefined &&
    process.platform === 'win32' &&
    (await pathsArePrivate([path])) !== ACL_VERDICTS.PRIVATE
  )
    throw new Error(TUNNEL_CODES.STATE);
  return text;
}

async function snapshot(
  layout: TunnelLayout,
  observed = false,
  requestedInstance?: string,
) {
  const read = () => readTunnelFile(layout, layout.state, TUNNEL.maxState);
  const raw = await read().catch(async () => {
    await delay(TUNNEL.pollMs);
    return read();
  });
  if (raw === undefined) {
    if (
      !observed &&
      (await readTunnelFile(layout, layout.lock, TUNNEL.maxState)) !== undefined
    )
      throw new Error(TUNNEL_CODES.STATE);
    return undefined;
  }
  const value: unknown = JSON.parse(raw);
  if (
    typeof value !== 'object' ||
    !value ||
    !('instance' in value) ||
    typeof value.instance !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value.instance) ||
    !('pid' in value) ||
    typeof value.pid !== 'number' ||
    !Number.isSafeInteger(value.pid) ||
    value.pid <= 0 ||
    !('updatedAt' in value) ||
    typeof value.updatedAt !== 'number' ||
    !('publicUrl' in value) ||
    !httpsOrigin(value.publicUrl) ||
    !('startedAt' in value) ||
    typeof value.startedAt !== 'number' ||
    !('port' in value) ||
    typeof value.port !== 'number' ||
    !('upstreamPort' in value) ||
    typeof value.upstreamPort !== 'number' ||
    !('draining' in value) ||
    typeof value.draining !== 'boolean' ||
    !('ready' in value) ||
    typeof value.ready !== 'boolean'
  )
    throw new Error(TUNNEL_CODES.STATE);
  if (requestedInstance !== undefined && value.instance !== requestedInstance)
    return undefined;
  try {
    process.kill(value.pid, 0);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH')
      throw new Error(TUNNEL_CODES.STATE);
    throw error;
  }
  if (Math.abs(Date.now() - value.updatedAt) > TUNNEL.maxSilenceMs)
    throw new Error(TUNNEL_CODES.STATE);
  return {
    instance: value.instance,
    pid: value.pid,
    updatedAt: value.updatedAt,
    publicUrl: httpsOrigin(value.publicUrl),
    startedAt: value.startedAt,
    port: value.port,
    upstreamPort: value.upstreamPort,
    provider: TUNNEL.provider,
    ready: value.ready && !value.draining,
    draining: value.draining,
  };
}

export async function readTunnelState(layout: TunnelLayout) {
  const initial = await snapshot(layout);
  if (!initial) return undefined;
  const deadline = performance.now() + TUNNEL.sampleMs * 2 + TUNNEL.pollMs;
  while (performance.now() < deadline) {
    await delay(TUNNEL.pollMs);
    const current = await snapshot(layout, true);
    if (!current) return undefined;
    if (
      current.instance === initial.instance &&
      current.updatedAt > initial.updatedAt
    )
      return current;
  }
  throw new Error(TUNNEL_CODES.STATE);
}

export async function stopTunnel(layout: TunnelLayout) {
  const state = await readTunnelState(layout);
  if (!state) return;
  await writePrivateFile(
    layout.stopRequest(state.instance),
    state.instance,
    TUNNEL.maxState,
  );
  const deadline = performance.now() + TUNNEL.stopMs;
  while (performance.now() < deadline) {
    if (!(await snapshot(layout, true, state.instance))) return;
    await delay(TUNNEL.pollMs);
  }
  throw new Error(TUNNEL_CODES.STOP);
}
