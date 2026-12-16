import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { SolanaNetwork } from '@gyblos/config/network';

import { harness } from './install-harness';
import { REPOSITORY_ROOT } from './node-config-fixtures';

export const NATIVE_VERSION = '0.1.0-beta.9';
export const nativeName = (version: string = NATIVE_VERSION) =>
  `gyblos-${version}-linux-x64`;
export const NATIVE_TOKEN = 'relay-token-for-tests-0123456789abcdef';
export const NATIVE_OWNER = '11111111111111111111111111111112';

const FAKE_GYBLOS = `#!/bin/sh
case "$*" in
  doctor) printf 'doctor token=%s\\n' "\${GYBLOS_RELAY_TOKEN:+set}" >>"$FAKE_GYBLOS_LOG" ;;
  'setup --role seller --mint '*)
    printf '%s\\n' "$*" >>"$FAKE_GYBLOS_LOG"
    [ -z "\${GYBLOS_RPC_URL:-}" ] || printf 'setup rpc=%s\\n' "$GYBLOS_RPC_URL" >>"$FAKE_GYBLOS_LOG"
    ;;
  'seller rpc set')
    printf '%s\\n' "$*" >>"$FAKE_GYBLOS_LOG"
    if [ -t 0 ]; then
      printf 'Solana mainnet RPC URL: '
      read prompted
      [ -n "$prompted" ] || exit 1
      printf 'rpc set prompted=%s\\n' "$prompted" >>"$FAKE_GYBLOS_LOG"
      exit 0
    fi
    [ -z "\${GYBLOS_RPC_URL:-}" ] || printf 'rpc set url=%s\\n' "$GYBLOS_RPC_URL" >>"$FAKE_GYBLOS_LOG"
    if [ -n "\${FAKE_RPC_SET_STALE:-}" ]; then
      printf '%s\\n' "gyblos seller rpc set: GYBLOS_RPC_URL already uses this seller's RPC." >&2
      exit 1
    fi
    exit "\${FAKE_RPC_SET_EXIT:-0}" ;;
  *) printf '%s\\n' "$*" >>"$FAKE_GYBLOS_LOG" ;;
esac
case "$*" in
  doctor)
    printf 'Seller doctor (read-only)\\n  owner  ${NATIVE_OWNER}\\n'
    exit "\${FAKE_DOCTOR_EXIT:-0}" ;;
  'config validate --config '*) exit "\${FAKE_VALIDATE_EXIT:-0}" ;;
esac
exit 0
`;
const LOGGING = (name: string) => `#!/bin/sh
printf '${name} %s\\n' "$*" >>"$FAKE_SYSTEM_LOG"
`;
const FAKE_UNAME = `#!/bin/sh
case "$1" in
  -s) printf '%s\\n' "\${FAKE_UNAME_S:-Linux}" ;;
  -m) printf '%s\\n' "\${FAKE_UNAME_M:-x86_64}" ;;
esac
`;

function executable(path: string, text: string) {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
}

export async function nativeHarness(options: { network?: SolanaNetwork } = {}) {
  const install = await harness({
    curl: true,
    copy: true,
    cosign: true,
    ...options,
  });
  const bin = join(install.root, 'bin');
  for (const name of ['ollama', 'systemctl', 'launchctl'])
    executable(join(bin, name), LOGGING(name));
  executable(join(bin, 'uname'), FAKE_UNAME);
  const pins: Record<string, string> = {
    'darwin-arm64': 'b'.repeat(64),
    'linux-arm64': 'c'.repeat(64),
    'linux-x64': '',
  };
  const publish = (version: string, platform = 'linux-x64') => {
    const name = `gyblos-${version}-${platform}`;
    const stage = join(install.root, 'stage', version, platform);
    mkdirSync(join(stage, name, 'bin'), { recursive: true });
    executable(join(stage, name, 'bin/gyblos'), FAKE_GYBLOS);
    const archive = join(install.release, `${name}.tar.gz`);
    spawnSync('tar', ['-czf', archive, '-C', stage, name]);
    writeFileSync(`${archive}.sigstore.json`, '{}');
    pins[platform] = createHash('sha256')
      .update(readFileSync(archive))
      .digest('hex');
    const pinned = spawnSync(
      'sh',
      [
        'scripts/pin-installer.sh',
        `ghcr.io/gyblos/seller:${version}@sha256:${'a'.repeat(64)}`,
        install.script,
      ],
      {
        cwd: REPOSITORY_ROOT,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          NATIVE_PINS: Object.entries(pins)
            .map(([pin, sha]) => `${pin}=${sha}`)
            .join(' '),
        },
      },
    );
    assert.equal(pinned.status, 0, pinned.stderr);
    return archive;
  };
  const archive = publish(NATIVE_VERSION, 'linux-x64');
  publish(NATIVE_VERSION, 'darwin-arm64');
  const home = join(install.root, '.gyblos');
  const gyblosLog = join(install.root, 'gyblos.log');
  const systemLog = join(install.root, 'system.log');
  const read = (path: string) =>
    existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : [];
  const run = (env: Record<string, string> = {}, args: string[] = []) =>
    install.run(
      {
        FAKE_DOCKER_INFO_EXIT: '1',
        GYBLOS_RELAY_TOKEN: NATIVE_TOKEN,
        GYBLOS_GUIDED: '0',
        FAKE_GYBLOS_LOG: gyblosLog,
        FAKE_SYSTEM_LOG: systemLog,
        ...env,
      },
      args,
    );
  const runPty = (env: Record<string, string> = {}, args: string[] = []) =>
    install.runPty(
      {
        FAKE_DOCKER_INFO_EXIT: '1',
        GYBLOS_RELAY_TOKEN: NATIVE_TOKEN,
        GYBLOS_GUIDED: '0',
        FAKE_GYBLOS_LOG: gyblosLog,
        FAKE_SYSTEM_LOG: systemLog,
        ...env,
      },
      args,
    );
  return {
    ...install,
    archive,
    publish,
    home,
    run,
    runPty,
    gyblos: () => read(gyblosLog),
    system: () => read(systemLog),
  };
}
