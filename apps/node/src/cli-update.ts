// Tells the operator of a released seller (image or packaged) when a newer release exists, for `gyblos
// seller status`. Both carry their version in GYBLOS_VERSION (set by the release build); a build without it, or with
// GYBLOS_UPDATE_CHECK=0, checks nothing. The check is one bounded HTTPS request for the latest release of
// the public repository, sending nothing about the seller; any failure is silent.
import {
  INSTALLERS,
  NODE_ENVIRONMENT,
  RUN_MODES,
  type RunMode,
} from '@gyblos/config';
import type { HomeRole } from '@gyblos/config/home';
import { SOLANA_NETWORKS, type SolanaNetwork } from '@gyblos/config/network';
import { boundedText } from '@gyblos/core/engine-http';
import type { DiscoveryFetch } from '@gyblos/discovery-http';
import { SELLER_RELEASE_PATTERN } from '@gyblos/protocol/seller-version';

export const UPDATE = {
  latestUrl: 'https://api.github.com/repos/Gyblos/gyblos-node/releases/latest',
  timeoutMs: 3_000,
  maxBytes: 262_144,
  versionEnv: NODE_ENVIRONMENT.version,
  switchEnv: 'GYBLOS_UPDATE_CHECK',
  strictEnv: 'GYBLOS_REQUIRE_SIGNATURE',
  checkIntervalMs: 86_400_000,
  installerMaxBytes: 1_048_576,
  downloadTimeoutMs: 30_000,
  downloadUrl: 'https://github.com/Gyblos/gyblos-node/releases/latest/download',
  signatureIdentity:
    '^https://github\\.com/Gyblos/gyblos-node/\\.github/workflows/release-seller-image\\.yml@refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.]+)?$',
  signatureIssuer: 'https://token.actions.githubusercontent.com',
  cosignMajor: 3,
} as const;

export const UPDATE_COMMANDS: Readonly<Record<HomeRole, string>> = {
  seller: 'gyblos seller update',
  buyer: 'gyblos buyer update',
};

export const WINDOWS_NPM_STEPS =
  'stop the seller with `gyblos seller service uninstall` if you installed the service, run `npm install -g gyblos@latest`, then `gyblos seller service install`';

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

export async function latestRelease(fetch: DiscoveryFetch) {
  try {
    const response = await fetch(UPDATE.latestUrl, {
      headers: { accept: 'application/vnd.github+json' },
      redirect: 'error',
      signal: AbortSignal.timeout(UPDATE.timeoutMs),
    });
    if (!response.ok) return undefined;
    const text = await boundedText(response, UPDATE.maxBytes);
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
  homeNetwork?: Promise<SolanaNetwork | undefined>,
  role: HomeRole = 'seller',
): Promise<string | undefined> {
  const current = environment[UPDATE.versionEnv];
  if (!current || !parse(current) || environment[UPDATE.switchEnv] === '0')
    return undefined;
  const latest = await latestRelease(fetch);
  if (!latest || !newerVersion(latest, current)) return undefined;
  const network = homeNetwork ? await homeNetwork : undefined;
  return updateAdvice(
    latest,
    current,
    environment,
    mode,
    platform,
    network,
    role,
  );
}

export function containerUpdate(network: SolanaNetwork | undefined) {
  const flag = network === SOLANA_NETWORKS.MAINNET ? ' --network mainnet' : '';
  return `run \`sh install.sh${flag} update\` where you installed the seller, with the same \`GYBLOS_DIR\` if you installed with one`;
}

export function updateAdvice(
  latest: string,
  current: string,
  environment: Readonly<Record<string, string | undefined>>,
  mode: RunMode,
  platform: NodeJS.Platform,
  network: SolanaNetwork | undefined,
  role: HomeRole,
) {
  let how = `run \`${UPDATE_COMMANDS[role]}\``;
  if (mode === RUN_MODES.SOURCE) how = 'install the new release';
  else if (mode === RUN_MODES.CONTAINER) how = containerUpdate(network);
  else if (
    environment[NODE_ENVIRONMENT.installedBy] === INSTALLERS.npm &&
    platform === 'win32'
  )
    how = WINDOWS_NPM_STEPS;
  return `v${latest} is available (this ${role} runs v${current}); ${how}.`;
}
