// Tells the operator of a released seller (image or packaged) when a newer release exists, for `gyblos
// seller status`. Both carry their version in GYBLOS_VERSION (set by the release build); a build without it, or with
// GYBLOS_UPDATE_CHECK=0, checks nothing. The check is one bounded HTTPS request for the latest release of
// the public repository, sending nothing about the seller; any failure is silent.
import {
  HOME_ENVIRONMENT,
  INSTALLERS,
  NODE_ENVIRONMENT,
  RUN_MODES,
  type RunMode,
} from '@gyblos/config';
import type { DiscoveryFetch } from '@gyblos/discovery-http';
import { SELLER_RELEASE_PATTERN } from '@gyblos/protocol/seller-version';

export const UPDATE = {
  latestUrl: 'https://api.github.com/repos/Gyblos/gyblos-node/releases/latest',
  timeoutMs: 3_000,
  maxBytes: 262_144,
  versionEnv: NODE_ENVIRONMENT.version,
  switchEnv: 'GYBLOS_UPDATE_CHECK',
} as const;

const NUMERIC = /^\d+$/;

function parse(text: string) {
  const match = SELLER_RELEASE_PATTERN.exec(text);
  if (!match) return undefined;
  return {
    core: [match[1], match[2], match[3]].map((part) => BigInt(part!)),
    pre: match[4] === undefined ? [] : match[4].split('.'),
  };
}

function compareIdentifiers(left: string, right: string) {
  const numericLeft = NUMERIC.test(left);
  const numericRight = NUMERIC.test(right);
  if (numericLeft && numericRight) {
    const difference = BigInt(left) - BigInt(right);
    return difference === 0n ? 0 : difference < 0n ? -1 : 1;
  }
  if (numericLeft) return -1;
  if (numericRight) return 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

// Whether candidate follows current by semantic-version precedence (semver.org §11); false when either is
// not a version.
export function newerVersion(candidate: string, current: string): boolean {
  const next = parse(candidate);
  const running = parse(current);
  if (!next || !running) return false;
  for (let index = 0; index < next.core.length; index += 1)
    if (next.core[index] !== running.core[index])
      return next.core[index]! > running.core[index]!;
  // A pre-release precedes its release.
  if (!next.pre.length || !running.pre.length)
    return !next.pre.length && !!running.pre.length;
  const shared = Math.min(next.pre.length, running.pre.length);
  for (let index = 0; index < shared; index += 1) {
    const order = compareIdentifiers(next.pre[index]!, running.pre[index]!);
    if (order) return order > 0;
  }
  return next.pre.length > running.pre.length;
}

async function boundedText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) return Buffer.concat(chunks).toString('utf8');
      size += part.value.byteLength;
      if (size > UPDATE.maxBytes) return undefined;
      chunks.push(part.value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

async function latestRelease(fetch: DiscoveryFetch) {
  try {
    const response = await fetch(UPDATE.latestUrl, {
      headers: { accept: 'application/vnd.github+json' },
      redirect: 'error',
      signal: AbortSignal.timeout(UPDATE.timeoutMs),
    });
    if (!response.ok) return undefined;
    const text = await boundedText(response);
    if (text === undefined) return undefined;
    const tag: unknown = (JSON.parse(text) as { tag_name?: unknown }).tag_name;
    return typeof tag === 'string' && tag.startsWith('v')
      ? tag.slice(1)
      : undefined;
  } catch {
    return undefined;
  }
}

// The line to show when a newer release exists, or undefined.
export async function updateNotice(
  environment: Readonly<Record<string, string | undefined>>,
  fetch: DiscoveryFetch,
  mode: RunMode,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  const current = environment[UPDATE.versionEnv];
  if (!current || !parse(current) || environment[UPDATE.switchEnv] === '0')
    return undefined;
  const latest = await latestRelease(fetch);
  if (!latest || !newerVersion(latest, current)) return undefined;
  // The image and the packaged release are installed and updated by install.sh (install.ps1 on Windows),
  // or npm's package by npm. The installers default to one directory, so a seller installed elsewhere is
  // updated only when the same GYBLOS_DIR (Docker) or GYBLOS_HOME (packaged) is given again.
  const sameDirectoryHint = (variable: string) =>
    `, with the same \`${variable}\` if you installed with one`;
  const installDirectory =
    mode === RUN_MODES.CONTAINER ? 'GYBLOS_DIR' : HOME_ENVIRONMENT.product;
  let how = `run \`sh install.sh update\` where you installed the seller${sameDirectoryHint(installDirectory)}`;
  if (mode === RUN_MODES.SOURCE) how = 'install the new release';
  else if (environment[NODE_ENVIRONMENT.installedBy] === INSTALLERS.npm)
    how =
      'run `npm install -g gyblos@latest`, then restart the seller (`gyblos seller service uninstall`, then `gyblos seller service install`)';
  else if (platform === 'win32')
    how = `run \`powershell -ExecutionPolicy Bypass -File install.ps1 update\` where you saved install.ps1${sameDirectoryHint(HOME_ENVIRONMENT.product)}`;
  return `v${latest} is available (this seller runs v${current}); ${how}.`;
}
