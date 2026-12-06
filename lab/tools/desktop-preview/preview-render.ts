import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const CHROME_CLOSE_GRACE_MS = 500;
const CHROME_ERROR_TAIL = 1000;
const CHROME_EXIT_MS = 3000;
const CHROME_KILL_GRACE_MS = 1000;
const PAGE_TIMEOUT_MS = 20_000;
const QUIET_MS = 150;
const POLL_MS = 25;

interface EvaluateResult {
  exceptionDetails?: {
    text?: string;
    exception?: {
      description?: string;
    };
  };
  result?: {
    value?: unknown;
  };
}

interface TargetCreated {
  targetId: string;
}

interface TargetAttached {
  sessionId: string;
}

interface PageStatus {
  complete: boolean;
  mutations: number;
  probe: boolean;
  probeDone: boolean;
}

interface PendingResponse {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
}

class DevToolsSocket {
  private closed = false;
  private nextId = 1;
  private readonly pending = new Map<number, PendingResponse>();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener('close', () => {
      this.close();
    });
  }

  static connect(url: string): Promise<DevToolsSocket> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      const fail = () => {
        reject(new Error('DevTools websocket failed'));
      };
      socket.addEventListener('error', fail, { once: true });
      socket.addEventListener(
        'open',
        () => {
          socket.removeEventListener('error', fail);
          resolve(new DevToolsSocket(socket));
        },
        { once: true },
      );
    });
  }

  listen(): void {
    this.socket.addEventListener('message', (event) => {
      const text =
        typeof event.data === 'string' ? event.data : String(event.data);
      const parsed = JSON.parse(text) as {
        error?: { message?: string };
        id?: number;
        result?: unknown;
      };
      if (typeof parsed.id !== 'number') return;
      const response = this.pending.get(parsed.id);
      if (!response) return;
      this.pending.delete(parsed.id);
      if (parsed.error) {
        response.reject(
          new Error(parsed.error.message ?? 'DevTools command failed'),
        );
      } else {
        response.resolve(parsed.result);
      }
    });
  }

  send<Result>(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ): Promise<Result> {
    const id = this.nextId++;
    const result = new Promise<Result>((resolve, reject) => {
      this.pending.set(id, {
        reject,
        resolve: (value) => {
          resolve(value as Result);
        },
      });
    });
    this.socket.send(
      JSON.stringify({
        id,
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }),
    );
    return result;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const response of this.pending.values()) {
      response.reject(new Error('DevTools websocket closed'));
    }
    this.pending.clear();
    this.socket.close();
  }
}

async function chromeProcess(chrome: string, args: string[]) {
  const child = spawn(chrome, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const listening = new Promise<string>((resolve, reject) => {
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      output += chunk;
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      const websocket = match?.[1];
      if (websocket) resolve(websocket);
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      reject(
        new Error(
          'Chrome exited before DevTools: ' +
            String(code) +
            '\n' +
            output.slice(-CHROME_ERROR_TAIL),
        ),
      );
    });
  });
  try {
    return { child, websocket: await listening };
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
}

async function exited(child: ChildProcess, timeoutMs: number) {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return Promise.race([
    once(child, 'exit').then(() => true),
    delay(timeoutMs).then(() => false),
  ]);
}

async function stopChrome(devtools: DevToolsSocket, child: ChildProcess) {
  try {
    await Promise.race([
      devtools.send('Browser.close', {}),
      delay(CHROME_CLOSE_GRACE_MS).then(() => undefined),
    ]);
  } catch {}
  if (!(await exited(child, CHROME_EXIT_MS))) {
    child.kill('SIGTERM');
    if (!(await exited(child, CHROME_KILL_GRACE_MS))) {
      child.kill('SIGKILL');
      await exited(child, CHROME_KILL_GRACE_MS);
    }
  }
}

async function evaluate<Result>(
  devtools: DevToolsSocket,
  sessionId: string,
  expression: string,
): Promise<Result> {
  const evaluated = await devtools.send<EvaluateResult>(
    'Runtime.evaluate',
    {
      awaitPromise: true,
      expression,
      returnByValue: true,
    },
    sessionId,
  );
  if (evaluated.exceptionDetails) {
    throw new Error(
      evaluated.exceptionDetails.exception?.description ??
        evaluated.exceptionDetails.text ??
        'DevTools evaluation failed',
    );
  }
  return evaluated.result?.value as Result;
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
        Boolean(document.getElementById('root')?.childElementCount) &&
        !document.querySelector('.preview-new-chat[disabled]'),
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
    latest = await evaluate<PageStatus>(
      devtools,
      sessionId,
      statusExpression(),
    );
    if (latest.mutations !== lastMutations) {
      lastMutations = latest.mutations;
      quietSince = Date.now();
    }
    const quietFor = Date.now() - quietSince;
    const complete = latest.complete && (!latest.probe || latest.probeDone);
    if (complete && quietFor >= QUIET_MS) {
      return evaluate<string>(
        devtools,
        sessionId,
        'document.documentElement.outerHTML',
      );
    }
    await delay(POLL_MS);
  }
  return evaluate<string>(
    devtools,
    sessionId,
    'document.documentElement.outerHTML',
  );
}

export async function render(
  root: string,
  url: URL,
  width: number,
  reduceMotion = false,
): Promise<string> {
  const browser = join(root, 'browser');
  const started = await chromeProcess(chromeExecutable(), [
    '--headless',
    ...(reduceMotion ? ['--force-prefers-reduced-motion'] : []),
    '--disable-background-networking',
    '--no-first-run',
    '--allow-file-access-from-files',
    '--disable-extensions',
    '--hide-scrollbars',
    '--remote-debugging-port=0',
    '--window-size=' + width + ',900',
    '--user-data-dir=' + browser,
    'about:blank',
  ]);
  const devtools = await DevToolsSocket.connect(started.websocket);
  devtools.listen();
  try {
    const created = await devtools.send<TargetCreated>('Target.createTarget', {
      url: 'about:blank',
    });
    const attached = await devtools.send<TargetAttached>(
      'Target.attachToTarget',
      {
        flatten: true,
        targetId: created.targetId,
      },
    );
    const sessionId = attached.sessionId;
    await devtools.send('Page.enable', {}, sessionId);
    await devtools.send('Runtime.enable', {}, sessionId);
    await devtools.send(
      'Page.addScriptToEvaluateOnNewDocument',
      {
        source:
          'window.__gyblosPreviewMutations=0;' +
          'new MutationObserver(()=>{window.__gyblosPreviewMutations++}).observe(document,{attributes:true,characterData:true,childList:true,subtree:true});',
      },
      sessionId,
    );
    await devtools.send(
      'Emulation.setDeviceMetricsOverride',
      {
        deviceScaleFactor: 1,
        height: 900,
        mobile: false,
        width,
      },
      sessionId,
    );
    await devtools.send('Page.navigate', { url: url.href }, sessionId);
    return await readPage(devtools, sessionId);
  } finally {
    await stopChrome(devtools, started.child);
    devtools.close();
  }
}

function chromeExecutable() {
  return process.env.CHROME_BIN ?? 'google-chrome';
}
