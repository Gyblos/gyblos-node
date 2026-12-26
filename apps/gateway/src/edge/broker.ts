import {
  COMMANDS,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  MANAGED_ACCOUNT_PREFIX,
  SSE,
  STATUS,
  TOKEN_PREFIX,
  WIRE,
  type Command,
} from '../constants';
import { parseAccounts } from '../contract';
import { frame, responseCode } from '../wire';
import { problem } from './http';
import { managedRoutes } from './pool';
import type { GatewayEnv } from './types';

export { dispatchFrame } from '../wire';

export interface BridgeSocket {
  accept: () => void;
  send: (data: string) => void;
  close: () => void;
  on: (
    event: 'message' | 'close' | 'error',
    cb: (event: { data: unknown }) => void,
  ) => void;
}
export async function buyerAccess(
  accounts: string,
  id: string | null,
  line: string | undefined,
  bindings?: GatewayEnv,
) {
  if (!line?.startsWith(TOKEN_PREFIX) || line.length > LIMITS.connectionKeyMax)
    return;
  const account =
    id?.startsWith(MANAGED_ACCOUNT_PREFIX) && bindings
      ? managedRoutes(bindings).find((row) => row.account.id === id)?.account
      : parseAccounts(accounts).find((expected) => expected.id === id);
  if (!account) return;
  const digest = (value: string) =>
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  const [expected, actual] = await Promise.all([
    digest(line),
    digest(TOKEN_PREFIX + account.secret),
  ]);
  const other = new Uint8Array(actual);
  const diff = new Uint8Array(expected).reduce(
    (d, x, i) => d | (x ^ (other[i] ?? 0)),
    0,
  );
  if (diff === 0) return account.id;
}
export function tunnel(
  peer: BridgeSocket,
  id: string,
  command: Command,
  body: unknown,
  abort: AbortSignal,
): Promise<Response> {
  return new Promise((resolve) => {
    let closed = false;
    let output: ReadableStreamDefaultController<Uint8Array> | undefined;
    let remaining: number = LIMITS.answer;
    const timeout = AbortSignal.timeout(
      command === COMMANDS.CHAT ? LIMITS.cliTimeout : LIMITS.controlTimeout,
    );
    const signal = AbortSignal.any([abort, timeout]);
    function close(cancel = false) {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', fail);
      try {
        if (cancel) peer.send(JSON.stringify({ id, type: WIRE.CANCEL }));
      } catch {}
      try {
        peer.close();
      } catch {}
    }
    function fail() {
      if (closed) return;
      close(true);
      if (output) output.error(Error(ERRORS.UPSTREAM));
      else resolve(problem(ERRORS.UNAVAILABLE, STATUS.DOWN));
    }
    function dispatch(event: { data: unknown }) {
      if (closed) return;
      const item = frame(event.data);
      if (!item || item.id !== id) return fail();
      if (!output) {
        if (
          item.type !== WIRE.HEAD ||
          !responseCode(item.status) ||
          typeof item.sse !== 'boolean'
        )
          return fail();
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            output = ctrl;
          },
          cancel() {
            close(true);
          },
        });
        resolve(
          new Response(stream, {
            status: item.status,
            headers: { 'content-type': item.sse ? SSE : JSON_TYPE },
          }),
        );
      } else if (item.type === WIRE.CHUNK && typeof item.data === 'string') {
        const bytes = new TextEncoder().encode(item.data);
        remaining -= bytes.byteLength;
        if (remaining < 0) return fail();
        output.enqueue(bytes);
      } else if (item.type === WIRE.END) {
        output.close();
        close();
      } else fail();
    }
    if (signal.aborted) return fail();
    signal.addEventListener('abort', fail, { once: true });
    try {
      peer.on('message', dispatch);
      peer.on('close', fail);
      peer.on('error', fail);
      peer.accept();
      peer.send(JSON.stringify({ id, type: WIRE.REQUEST, command, body }));
    } catch {
      fail();
    }
  });
}
