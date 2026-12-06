import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

import { PREVIEW_BROWSER } from './constants';

function stopChrome(child: ChildProcess, exited: boolean) {
  child.stdout?.destroy();
  child.stderr?.destroy();
  if (exited) return;
  try {
    if (process.platform === 'win32' || child.pid === undefined)
      child.kill('SIGKILL');
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    return;
  }
}

function chromeErrorDetail(stderr: string) {
  const clean = Array.from(stderr.trim(), (char) =>
    char < ' ' && char !== '\n' && char !== '\r' && char !== '\t' ? '' : char,
  ).join('');
  const bounded = clean.slice(0, PREVIEW_BROWSER.DOM_ERROR_MAX_CHARS);
  return bounded ? 'stderr: ' + bounded : 'no captured stderr';
}

export async function render(
  root: string,
  url: URL,
  width: number,
  reduceMotion = false,
) {
  const child = spawn(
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
    { detached: process.platform !== 'win32' },
  );
  return await new Promise<string>((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let exited = false;
    let settled = false;
    const stop = () => stopChrome(child, exited);
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stop();
      if (error) reject(error);
      else resolve(stdout);
    };
    const timer = setTimeout(
      () => finish(new Error('Chrome DOM capture timed out')),
      PREVIEW_BROWSER.DOM_TIMEOUT_MS,
    );
    child.on('error', (error) => finish(error));
    child.on('exit', () => {
      exited = true;
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < PREVIEW_BROWSER.DOM_ERROR_MAX_CHARS)
        stderr = (stderr + chunk).slice(0, PREVIEW_BROWSER.DOM_ERROR_MAX_CHARS);
    });
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > PREVIEW_BROWSER.DOM_MAX_BYTES)
        finish(new Error('Chrome DOM capture exceeded its output limit'));
      else if (stdout.trimEnd().endsWith('</html>')) finish();
    });
    child.on('close', (code) => {
      if (stdout.trimEnd().endsWith('</html>')) finish();
      else
        finish(
          new Error(
            'Chrome DOM capture exited with code ' +
              String(code) +
              ': ' +
              chromeErrorDetail(stderr),
          ),
        );
    });
  });
}
