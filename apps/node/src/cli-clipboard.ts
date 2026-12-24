import { spawn } from 'node:child_process';

type Platform = NodeJS.Platform;

const CLIPBOARD_BY_PLATFORM: Readonly<
  Partial<Record<Platform, readonly [string, readonly string[]]>>
> = {
  darwin: ['pbcopy', []],
  win32: ['clip', []],
  linux: ['xclip', ['-selection', 'clipboard']],
  freebsd: ['xclip', ['-selection', 'clipboard']],
  openbsd: ['xclip', ['-selection', 'clipboard']],
};

export function copyToClipboard(
  text: string,
  platform: Platform = process.platform,
): Promise<boolean> {
  const entry = CLIPBOARD_BY_PLATFORM[platform];
  if (!entry) return Promise.resolve(false);
  const [command, args] = entry;
  return new Promise((resolve) => {
    const child = spawn(command, [...args], {
      stdio: ['pipe', 'ignore', 'ignore'],
      timeout: 5000,
    });
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
    child.stdin.on('error', () => resolve(false));
    child.stdin.write(text);
    child.stdin.end();
  });
}
