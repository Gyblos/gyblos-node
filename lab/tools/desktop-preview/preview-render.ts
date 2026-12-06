import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

function dumpedDom(error: unknown) {
  if (typeof error !== 'object' || error === null || !('stdout' in error))
    return null;
  const { stdout } = error;
  return typeof stdout === 'string' && stdout.includes('</html>')
    ? stdout
    : null;
}

export async function render(
  root: string,
  url: URL,
  width: number,
  reduceMotion = false,
) {
  try {
    const { stdout } = await promisify(execFile)(
      process.env.CHROME_BIN || 'google-chrome',
      [
        '--headless',
        ...(reduceMotion ? ['--force-prefers-reduced-motion'] : []),
        '--disable-background-networking',
        '--no-first-run',
        '--allow-file-access-from-files',
        '--disable-extensions',
        '--hide-scrollbars',
        '--dump-dom',
        '--virtual-time-budget=12000',
        '--window-size=' + width + ',900',
        '--user-data-dir=' + join(root, 'browser'),
        url.href,
      ],
      { timeout: 60000, maxBuffer: 2_000_000 },
    );
    return stdout;
  } catch (error) {
    const stdout = dumpedDom(error);
    if (stdout === null) throw error;
    return stdout;
  }
}
