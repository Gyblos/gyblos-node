import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

import { DESKTOP_UPDATE } from './constants';
import { DesktopUpdateError } from './update-check';

type DesktopRun = (file: string, args: readonly string[]) => Promise<string>;

const TOOL_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

export const runDesktopCommand: DesktopRun = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        timeout: DESKTOP_UPDATE.COMMAND_TIMEOUT_MS,
        maxBuffer: DESKTOP_UPDATE.COMMAND_MAX_BUFFER,
        env: { PATH: TOOL_PATH },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

export async function extractDesktopUpdate(
  zip: string,
  stage: string,
  run: DesktopRun,
): Promise<string> {
  try {
    await run('/usr/bin/ditto', ['-x', '-k', zip, stage]);
  } catch {
    throw new DesktopUpdateError(DESKTOP_UPDATE.FAILURE.VERIFY);
  } finally {
    await rm(zip, { force: true });
  }
  const found = await appBundles(stage);
  if (found.length !== 1)
    throw new DesktopUpdateError(DESKTOP_UPDATE.FAILURE.VERIFY);
  return found[0]!;
}

async function appBundles(stage: string) {
  const folders = await readdir(stage, { withFileTypes: true });
  const candidates = [
    DESKTOP_UPDATE.APP_NAME,
    ...folders
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(entry.name, DESKTOP_UPDATE.APP_NAME)),
  ];
  const found: string[] = [];
  for (const candidate of candidates) {
    const path = join(stage, candidate);
    if ((await lstat(path).catch(() => null))?.isDirectory()) found.push(path);
  }
  return found;
}

export async function verifyDesktopBundle(
  bundle: string,
  version: string,
  run: DesktopRun,
): Promise<void> {
  const plist = join(bundle, 'Contents', 'Info.plist');
  const read = async (key: string) =>
    (
      await run('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist])
    ).trim();
  try {
    if (
      (await read('CFBundleIdentifier')) !== DESKTOP_UPDATE.BUNDLE_ID ||
      (await read('CFBundleShortVersionString')) !== version
    )
      throw new DesktopUpdateError(DESKTOP_UPDATE.FAILURE.VERIFY);
    await run('/usr/bin/codesign', [
      '--verify',
      '--deep',
      '--strict',
      '-R=' + DESKTOP_UPDATE.REQUIREMENT,
      bundle,
    ]);
    await run('/usr/sbin/spctl', ['--assess', '--type', 'execute', bundle]);
  } catch (error) {
    if (error instanceof DesktopUpdateError) throw error;
    throw new DesktopUpdateError(DESKTOP_UPDATE.FAILURE.VERIFY);
  }
}

const HANDOFF = [
  'pid=$1; bundle=$2; target=$3; stage=$4; requirement=$5',
  'while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done',
  'if codesign --verify --deep --strict -R="$requirement" "$bundle" && mv "$target" "$stage/previous.app" && mv "$bundle" "$target"; then',
  '  rm -rf "$stage"',
  'else',
  '  if [ ! -e "$target" ] && [ -d "$stage/previous.app" ]; then mv "$stage/previous.app" "$target"; fi',
  '  if [ -e "$target" ]; then rm -rf "$stage"; fi',
  'fi',
  'open "$target"',
].join('\n');

export function applyDesktopUpdate(input: {
  pid: number;
  bundle: string;
  target: string;
  stage: string;
  path?: string;
}): ChildProcess {
  return spawn(
    '/bin/sh',
    [
      '-c',
      HANDOFF,
      'gyblos-update',
      String(input.pid),
      input.bundle,
      input.target,
      input.stage,
      DESKTOP_UPDATE.REQUIREMENT,
    ],
    {
      detached: true,
      stdio: 'ignore',
      env: { PATH: input.path ?? TOOL_PATH },
    },
  );
}
