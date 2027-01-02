import { spawn, type ChildProcess } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  DevToolsSocket,
  protocolError,
  recordValue,
  requiredRecord,
  requiredString,
} from './devtools-socket';

const CHROME_CLOSE_GRACE_MS = 500;
const CHROME_CONNECT_ATTEMPTS = 2;
const CHROME_EXIT_MS = 3000;
const CHROME_KILL_GRACE_MS = 1000;
const CHROME_STARTUP_MS = 30_000;
const CHROME_STDERR_TAIL = 200;
const PAGE_TIMEOUT_MS = 20_000;
const QUIET_MS = 150;
const POLL_MS = 25;
const WINDOW_HEIGHT = 900;
const MOUSE_POINTER =
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4';

interface PageStatus {
  complete: boolean;
  mutations: number;
  probe: boolean;
  probeDone: boolean;
}

function devtoolsEndpoint(value: string) {
  try {
    const endpoint = new URL(value);
    const loopback =
      endpoint.hostname === '127.0.0.1' || endpoint.hostname === '[::1]';
    if (
      endpoint.protocol === 'ws:' &&
      loopback &&
      endpoint.pathname.startsWith('/devtools/browser/')
    ) {
      return endpoint.href;
    }
  } catch {}
  throw new Error('Chrome DevTools endpoint invalid');
}

class EarlyBrowserExit extends Error {}

async function chromeProcess(args: string[]) {
  const child = spawn(process.env.CHROME_BIN || 'google-chrome', args, {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const listening = new Promise<string>((resolve, reject) => {
    let output = '';
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function cleanup() {
      if (timer) clearTimeout(timer);
      child.stderr.off('data', read);
      child.off('error', failStart);
      child.off('exit', failExit);
    }
    function settle(complete: () => void) {
      if (settled) return;
      settled = true;
      cleanup();
      complete();
    }
    function failStart() {
      settle(() => {
        reject(new Error('Chrome failed to start'));
      });
    }
    function failExit(code: number | null, signal: NodeJS.Signals | null) {
      const message =
        'Chrome exited before DevTools: ' + String(signal ?? code);
      settle(() => reject(new EarlyBrowserExit(message)));
    }
    function read(chunk: string) {
      const text = output + chunk;
      output = text.slice(-CHROME_STDERR_TAIL);
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(text);
      const websocket = match?.[1];
      if (!websocket) return;
      try {
        const endpoint = devtoolsEndpoint(websocket);
        settle(() => resolve(endpoint));
      } catch {
        settle(() => {
          reject(new Error('Chrome DevTools endpoint invalid'));
        });
      }
    }
    timer = setTimeout(() => {
      settle(() => {
        reject(new Error('Chrome DevTools startup timed out'));
      });
    }, CHROME_STARTUP_MS);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', read);
    child.once('error', failStart);
    child.once('exit', failExit);
  });
  try {
    return { child, websocket: await listening };
  } catch (error) {
    child.kill('SIGKILL');
    await exited(child, CHROME_KILL_GRACE_MS);
    throw error;
  }
}

async function exited(child: ChildProcess, timeoutMs: number) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off('exit', done);
      resolve(false);
    }, timeoutMs);
    child.once('exit', done);
  });
}

async function stopChrome(
  devtools: DevToolsSocket | undefined,
  child: ChildProcess,
) {
  if (devtools) {
    try {
      await Promise.race([
        devtools.send('Browser.close', {}),
        delay(CHROME_CLOSE_GRACE_MS).then(() => undefined),
      ]);
    } catch {}
  }
  if (!(await exited(child, CHROME_EXIT_MS))) {
    child.kill('SIGTERM');
    if (!(await exited(child, CHROME_KILL_GRACE_MS))) {
      child.kill('SIGKILL');
      await exited(child, CHROME_KILL_GRACE_MS);
    }
  }
}

async function evaluate(
  devtools: DevToolsSocket,
  sessionId: string,
  expression: string,
): Promise<unknown> {
  const response = await devtools.command(
    'Runtime.evaluate',
    {
      awaitPromise: true,
      expression,
      returnByValue: true,
    },
    sessionId,
  );
  if (response.exceptionDetails !== undefined) {
    throw new Error('DevTools evaluation failed');
  }
  const result = recordValue(response.result);
  if (!result || !('value' in result)) throw protocolError();
  return result.value;
}

function pageStatus(value: unknown): PageStatus {
  const record = requiredRecord(value);
  if (
    typeof record.complete !== 'boolean' ||
    typeof record.mutations !== 'number' ||
    !Number.isFinite(record.mutations) ||
    typeof record.probe !== 'boolean' ||
    typeof record.probeDone !== 'boolean'
  ) {
    throw protocolError();
  }
  return {
    complete: record.complete,
    mutations: record.mutations,
    probe: record.probe,
    probeDone: record.probeDone,
  };
}

async function evaluateStatus(devtools: DevToolsSocket, sessionId: string) {
  return pageStatus(await evaluate(devtools, sessionId, statusExpression()));
}

async function evaluateHtml(devtools: DevToolsSocket, sessionId: string) {
  const value = await evaluate(
    devtools,
    sessionId,
    "(()=>{const type=document.doctype?'<!DOCTYPE '+document.doctype.name+'>\\n':'';return type+document.documentElement.outerHTML+'\\n'})()",
  );
  if (typeof value !== 'string') throw protocolError();
  return value;
}

function statusExpression() {
  return `(() => {
    const root = document.documentElement;
    const values = [
      root?.dataset.layoutPassed,
      root?.dataset.recoveryPassed,
      root?.dataset.probePassed,
    ].filter(Boolean);
    const probeValue = values[0] || '';
    return {
      complete:
        document.readyState === 'complete' &&
        document.fonts.status !== 'loading' &&
        Boolean(document.getElementById('root')?.childElementCount) &&
        !document.querySelector('.preview-new-chat[disabled]') &&
        !document.querySelector('.buyer-welcome-body > [role="status"]:not(.pk-notice)') &&
        !document.querySelector(':active-view-transition'),
      mutations: window.__gyblosPreviewMutations || 0,
      probe: Boolean(document.querySelector('script[src*="probe"]')),
      probeDone: Boolean(probeValue && !probeValue.startsWith('awaiting')),
    };
  })()`;
}

async function readPage(
  devtools: DevToolsSocket,
  sessionId: string,
): Promise<string> {
  const deadline = Date.now() + PAGE_TIMEOUT_MS;
  let lastMutations = -1;
  let quietSince = Date.now();
  let latest: PageStatus | undefined;
  while (Date.now() < deadline) {
    latest = await evaluateStatus(devtools, sessionId);
    if (latest.mutations !== lastMutations) {
      lastMutations = latest.mutations;
      quietSince = Date.now();
    }
    const quietFor = Date.now() - quietSince;
    const complete = latest.complete && (!latest.probe || latest.probeDone);
    if (complete && quietFor >= QUIET_MS) {
      return evaluateHtml(devtools, sessionId);
    }
    await delay(POLL_MS);
  }
  return evaluateHtml(devtools, sessionId);
}

export async function render(
  root: string,
  url: URL,
  width: number,
  reduceMotion = false,
): Promise<string> {
  return withPreviewPage(root, url, width, reduceMotion, readPage);
}

export async function captureScreenshot(
  root: string,
  url: URL,
  width: number,
  file: string,
  options: { reduceMotion?: boolean } = {},
): Promise<void> {
  await withPreviewPage(
    root,
    url,
    width,
    options.reduceMotion ?? false,
    async (devtools, sessionId) => {
      await readPage(devtools, sessionId);
      const shot = await devtools.command(
        'Page.captureScreenshot',
        { format: 'png', fromSurface: true },
        sessionId,
      );
      await writeFile(
        file,
        Buffer.from(requiredString(shot, 'data'), 'base64'),
      );
    },
  );
}

async function connectedChrome(root: string, args: string[]) {
  for (let attempt = 1; ; attempt++) {
    let child: ChildProcess | undefined;
    try {
      const browser = await chromeProcess([
        ...args,
        '--user-data-dir=' + join(root, 'browser-' + attempt),
        'about:blank',
      ]);
      child = browser.child;
      const devtools = await DevToolsSocket.connect(browser.websocket);
      return { child, devtools };
    } catch (error) {
      if (child) await stopChrome(undefined, child);
      else if (!(error instanceof EarlyBrowserExit)) throw error;
      if (attempt === CHROME_CONNECT_ATTEMPTS) throw error;
    }
  }
}

export async function withPreviewPage<T>(
  root: string,
  url: URL,
  width: number,
  reduceMotion: boolean,
  run: (devtools: DevToolsSocket, sessionId: string) => Promise<T>,
): Promise<T> {
  const browser = await openBrowser(root, width, reduceMotion);
  try {
    return await visit(browser.devtools, url, width, run);
  } finally {
    await browser.close();
  }
}

export async function openPreviewSession(
  root: string,
  width: number,
  reduceMotion: boolean,
) {
  const browser = await openBrowser(root, width, reduceMotion);
  return {
    close: browser.close,
    render: (url: URL) =>
      browser.devtools.isolated((context) =>
        visit(browser.devtools, url, width, readPage, context),
      ),
  };
}

async function openBrowser(root: string, width: number, reduceMotion: boolean) {
  const { child, devtools } = await connectedChrome(root, [
    '--headless',
    ...(reduceMotion ? ['--force-prefers-reduced-motion'] : []),
    '--disable-background-networking',
    '--no-first-run',
    '--use-mock-keychain',
    '--allow-file-access-from-files',
    '--disable-extensions',
    '--hide-scrollbars',
    MOUSE_POINTER,
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    '--window-size=' + width + ',' + WINDOW_HEIGHT,
  ]);
  devtools.listen();
  return {
    devtools,
    async close() {
      try {
        await stopChrome(devtools, child);
      } finally {
        devtools.close();
      }
    },
  };
}

async function visit<T>(
  devtools: DevToolsSocket,
  url: URL,
  width: number,
  run: (devtools: DevToolsSocket, sessionId: string) => Promise<T>,
  browserContextId?: string,
) {
  const sessionId = await devtools.attachPage(browserContextId);
  await devtools.command('Page.enable', {}, sessionId);
  await devtools.command('Runtime.enable', {}, sessionId);
  await devtools.command(
    'Page.addScriptToEvaluateOnNewDocument',
    {
      source:
        'window.__gyblosPreviewMutations=0;' +
        'new MutationObserver(()=>{window.__gyblosPreviewMutations++}).observe(document,{attributes:true,characterData:true,childList:true,subtree:true});',
    },
    sessionId,
  );
  await devtools.command(
    'Emulation.setDeviceMetricsOverride',
    {
      deviceScaleFactor: 1,
      height: WINDOW_HEIGHT,
      mobile: false,
      width,
    },
    sessionId,
  );
  await devtools.command('Page.navigate', { url: url.href }, sessionId);
  return run(devtools, sessionId);
}
