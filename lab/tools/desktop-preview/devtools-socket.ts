const DEVTOOLS_COMMAND_MS = 5000;
const DEVTOOLS_CONNECT_MS = 5000;
const DEVTOOLS_MESSAGE_CHARS = 2_000_000;

interface DevToolsEnvelope {
  event: boolean;
  hasError: boolean;
  id?: number;
  result?: unknown;
}

interface PendingResponse {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
}

export function protocolError() {
  return new Error('DevTools protocol failed');
}

export function recordValue(
  value: unknown,
): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

export function requiredRecord(value: unknown) {
  const record = recordValue(value);
  if (!record) throw protocolError();
  return record;
}

export function requiredString(record: Record<string, unknown>, key: string) {
  const value = record[key];
  if (typeof value !== 'string' || value.length === 0) {
    throw protocolError();
  }
  return value;
}

function readEnvelope(value: unknown): DevToolsEnvelope | undefined {
  const object = recordValue(value);
  if (!object) return undefined;
  if ('id' in object) {
    const id = object.id;
    const hasError = 'error' in object;
    const hasResult = 'result' in object;
    if (typeof id !== 'number' || !Number.isInteger(id)) return undefined;
    if (hasError === hasResult) return undefined;
    return { event: false, hasError, id, result: object.result };
  }
  if (typeof object.method === 'string') {
    return { event: true, hasError: false };
  }
  return undefined;
}

export class DevToolsSocket {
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
      let socket: WebSocket;
      try {
        socket = new WebSocket(url);
      } catch {
        reject(new Error('DevTools websocket failed'));
        return;
      }
      let settled = false;
      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.close();
        reject(new Error('DevTools websocket failed'));
      };
      const open = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeEventListener('close', fail);
        socket.removeEventListener('error', fail);
        resolve(new DevToolsSocket(socket));
      };
      const timer = setTimeout(fail, DEVTOOLS_CONNECT_MS);
      socket.addEventListener('close', fail, { once: true });
      socket.addEventListener('error', fail, { once: true });
      socket.addEventListener('open', open, { once: true });
    });
  }

  onEvent?: (event: unknown) => void;

  listen(): void {
    this.socket.addEventListener('message', (event) => {
      const text =
        typeof event.data === 'string' ? event.data : String(event.data);
      if (text.length > DEVTOOLS_MESSAGE_CHARS) {
        this.fail(protocolError());
        return;
      }
      let decoded: unknown;
      try {
        decoded = JSON.parse(text);
      } catch {
        this.fail(protocolError());
        return;
      }
      const envelope = readEnvelope(decoded);
      if (!envelope) {
        this.fail(protocolError());
        return;
      }
      if (envelope.event) this.onEvent?.(decoded);
      if (envelope.event || envelope.id === undefined) return;
      const response = this.pending.get(envelope.id);
      if (!response) return;
      this.pending.delete(envelope.id);
      if (envelope.hasError) {
        response.reject(new Error('DevTools command failed'));
      } else {
        response.resolve(envelope.result);
      }
    });
  }

  async command(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ) {
    return requiredRecord(await this.send(method, params, sessionId));
  }

  async isolated<T>(run: (context: string) => Promise<T>): Promise<T> {
    const context = await this.command('Target.createBrowserContext', {
      disposeOnDetach: true,
    });
    const browserContextId = requiredString(context, 'browserContextId');
    const dispose = () =>
      this.command('Target.disposeBrowserContext', { browserContextId });
    let result: T;
    try {
      result = await run(browserContextId);
    } catch (cause) {
      try {
        await dispose();
      } catch {
        throw new AggregateError(
          [cause, new Error('Browser context cleanup failed')],
          'Preview visit failed',
          { cause },
        );
      }
      throw cause;
    }
    await dispose();
    return result;
  }

  async attachPage(browserContextId?: string) {
    const created = await this.command('Target.createTarget', {
      url: 'about:blank',
      browserContextId,
    });
    const attached = await this.command('Target.attachToTarget', {
      flatten: true,
      targetId: requiredString(created, 'targetId'),
    });
    return requiredString(attached, 'sessionId');
  }

  send(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error('DevTools websocket closed'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('DevTools command timed out'));
      }, DEVTOOLS_COMMAND_MS);
      this.pending.set(id, {
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
      });
      try {
        this.socket.send(
          JSON.stringify({
            id,
            method,
            params,
            ...(sessionId ? { sessionId } : {}),
          }),
        );
      } catch {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new Error('DevTools websocket failed'));
      }
    });
  }

  close(): void {
    this.fail(new Error('DevTools websocket closed'));
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const response of this.pending.values()) {
      response.reject(error);
    }
    this.pending.clear();
    this.socket.close();
  }
}
