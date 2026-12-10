import { DESKTOP_UPDATE } from './constants';

export interface DesktopArchive {
  name: string;
  url: string;
  checksumUrl: string;
  size: number;
}
export interface DesktopUpdate {
  current: string;
  available: string | null;
  installable: boolean;
  archive: DesktopArchive | null;
}
export type DesktopUpdateFailure =
  (typeof DESKTOP_UPDATE.FAILURE)[keyof typeof DESKTOP_UPDATE.FAILURE];
export class DesktopUpdateError extends Error {
  constructor(readonly reason: DesktopUpdateFailure) {
    super(reason);
  }
}
export function noUpdate(current: string): DesktopUpdate {
  return { current, available: null, installable: false, archive: null };
}
const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;
function version(text: string) {
  if (text.length > DESKTOP_UPDATE.MAX_VERSION) return null;
  const parts = VERSION.exec(text);
  if (!parts) return null;
  const [, major, minor, patch, prerelease] = parts;
  return {
    core: [BigInt(major!), BigInt(minor!), BigInt(patch!)],
    pre: prerelease?.split('.') ?? [],
  };
}
function newer(candidate: string, current: string) {
  const next = version(candidate);
  const running = version(current);
  if (!next || !running) return false;
  for (let i = 0; i < next.core.length; i++)
    if (next.core[i] !== running.core[i])
      return next.core[i]! > running.core[i]!;
  if (!next.pre.length || !running.pre.length)
    return !next.pre.length && !!running.pre.length;
  for (let i = 0; i < Math.min(next.pre.length, running.pre.length); i++) {
    const x = next.pre[i]!;
    const y = running.pre[i]!;
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    return nx && ny ? BigInt(x) > BigInt(y) : nx !== ny ? !nx : x > y;
  }
  return next.pre.length > running.pre.length;
}
function assetOf(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  return typeof row.name === 'string' &&
    typeof row.size === 'number' &&
    typeof row.browser_download_url === 'string'
    ? {
        name: row.name,
        size: row.size,
        url: row.browser_download_url,
      }
    : null;
}
function installableArchive(
  tag: string,
  platform: NodeJS.Platform,
  arch: string,
  assets: readonly unknown[],
): DesktopArchive | null {
  if (platform !== 'darwin' || arch !== 'arm64') return null;
  const name = 'gyblos-desktop-' + tag + '-darwin-arm64.zip';
  const found = assets.map(assetOf);
  const zip = found.find((item) => item?.name === name);
  const sum = found.find((item) => item?.name === name + '.sha256');
  const prefix = DESKTOP_UPDATE.ASSET_BASE + tag + '/';
  if (
    !zip ||
    !sum ||
    zip.url !== prefix + name ||
    sum.url !== prefix + name + '.sha256' ||
    !Number.isSafeInteger(zip.size) ||
    zip.size <= 0 ||
    zip.size > DESKTOP_UPDATE.MAX_ARCHIVE_BYTES
  )
    return null;
  return { name, url: zip.url, checksumUrl: sum.url, size: zip.size };
}
async function latest(response: Response) {
  if (!response.ok || !response.body) throw new Error('Release unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > DESKTOP_UPDATE.MAX_BYTES) throw new Error('Release too large');
      chunks.push(part.value);
    }
    const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return data && typeof data === 'object' && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
export async function checkDesktopUpdate(
  current: string,
  platform: NodeJS.Platform,
  arch: string,
  request: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<DesktopUpdate> {
  let available: string | null = null;
  let archive: DesktopArchive | null = null;
  if (!version(current) || signal?.aborted)
    return { current, available, installable: false, archive };
  try {
    const deadline = AbortSignal.timeout(DESKTOP_UPDATE.TIMEOUT_MS);
    const response = await request(DESKTOP_UPDATE.LATEST, {
      method: 'GET',
      headers: { accept: 'application/vnd.github+json' },
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    const row = await latest(response);
    if (
      row?.draft === false &&
      typeof row.tag_name === 'string' &&
      row.tag_name.startsWith('v') &&
      Array.isArray(row.assets)
    ) {
      const tag = row.tag_name.slice(1);
      const base = 'gyblos-desktop-' + tag + '-' + platform + '-' + arch;
      if (
        newer(tag, current) &&
        row.assets.some(
          (asset: unknown) =>
            asset &&
            typeof asset === 'object' &&
            'name' in asset &&
            [base + '.zip', base + '.deb', base + '.tar.gz'].includes(
              String(asset.name),
            ),
        )
      )
        available = tag;
      archive = available
        ? installableArchive(tag, platform, arch, row.assets)
        : null;
    }
  } catch {
    /* Offline or invalid release data never blocks chat. */
  }
  const shown = signal?.aborted ? null : available;
  return {
    current,
    available: shown,
    installable: shown !== null && archive !== null,
    archive: shown === null ? null : archive,
  };
}
