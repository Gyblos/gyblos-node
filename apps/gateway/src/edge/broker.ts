import type { WebSocket as Peer } from '@cloudflare/workers-types';

import { BUYER_API } from '@gyblos/protocol/buyer-api';

import {
  BUS,
  COMMANDS,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  MANAGED_ACCOUNT_PREFIX,
  MANAGED_TRANSPORT,
  SSE,
  STATUS,
  TOKEN_PREFIX,
  UPGRADE,
  WIRE,
  type Command,
} from '../constants';
import { parseAccounts, sharedBuyer } from '../contract';
import { capacityHeader, frame } from '../wire';
import { problem } from './http';
import { managedRoutes, type ManagedRoute } from './pool';
import { freeBuyers, NoSlot } from './shared';
import type { GatewayEnv, GatewayPorts } from './types';

export { dispatchFrame } from '../wire';
export { Connections } from './connections';

export interface BridgeSocket {
  accept: () => void;
  send: (data: string) => void;
  close: () => void;
  on: (
    event: 'message' | 'close' | 'error',
    cb: (event: { data: unknown }) => void,
  ) => void;
}
const digest = (value: string) =>
  crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
function offerCapacity(route: ManagedRoute | undefined) {
  return route
    ? capacityHeader(
        route.capacity,
        route.transport === MANAGED_TRANSPORT.HTTPS,
      )
    : null;
}
async function bridgeBinding(
  id: string,
  capacity: string | null,
  line: string,
) {
  const hash = await digest(JSON.stringify([id, capacity, line]));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}
export async function buyerAccess(
  accounts: string,
  id: string | null,
  line: string | undefined,
  bindings?: GatewayEnv,
  capacity: string | null = null,
) {
  if (!line?.startsWith(TOKEN_PREFIX) || line.length > LIMITS.connectionKeyMax)
    return;
  const managed = id?.startsWith(MANAGED_ACCOUNT_PREFIX);
  const route =
    managed && bindings
      ? managedRoutes(bindings).find((row) => row.account.id === id)
      : undefined;
  const account = managed
    ? route?.account
    : id && sharedBuyer(id) && bindings
      ? freeBuyers(bindings).find((row) => row.account.id === id)?.account
      : parseAccounts(accounts).find((expected) => expected.id === id);
  if (!account || capacity !== offerCapacity(route)) return;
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
export interface Channels {
  getByName(name: string): {
    fetch: (
      url: string,
      init: RequestInit,
    ) => Promise<Response & { webSocket?: Peer | null }>;
  };
}
const upgrade = { headers: { upgrade: UPGRADE } };
const internal = 'https://bridge.invalid';
function channel(socket: Peer): BridgeSocket {
  return {
    accept: () => socket.accept(),
    close: () => socket.close(BUS.CLOSE),
    send: (data) => socket.send(data),
    on: (name, fn) => {
      if (name === 'message')
        socket.addEventListener('message', (event) => fn({ data: event.data }));
      else socket.addEventListener(name, () => fn({ data: undefined }));
    },
  };
}
function unavailable(unsent: boolean) {
  return unsent
    ? Response.json(
        { error: { [BUYER_API.NEVER_SENT_FIELD]: true } },
        { status: STATUS.DOWN },
      )
    : problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
}
export function bridgePort(
  channels: Channels,
  bindings: GatewayEnv,
): GatewayPorts['bridge'] {
  return async (account, command, body, signal, maskScope) => {
    const managed = account.id.startsWith(MANAGED_ACCOUNT_PREFIX);
    const inference = managed && command === COMMANDS.CHAT;
    const shared = sharedBuyer(account.id);
    let busy = false;
    const id = crypto.randomUUID();
    let socket: Peer | undefined | null;
    let scoped = false;
    try {
      const route = managed
        ? managedRoutes(bindings).find((row) => row.account.id === account.id)
        : undefined;
      const capacity = offerCapacity(route);
      if ((managed || command === COMMANDS.RECEIPT) && !route)
        return unavailable(inference);
      const binding = await bridgeBinding(
        account.id,
        capacity,
        TOKEN_PREFIX + (route?.account.secret ?? account.secret),
      );
      const stub = channels.getByName(account.id);
      if (shared && command === COMMANDS.MODELS)
        return await stub.fetch(internal + BUS.CATALOG, {
          headers: { [BUS.BINDING]: binding },
          signal,
        });
      const response = await stub.fetch(internal + BUS.CALL + id, {
        headers: {
          ...upgrade.headers,
          [BUS.BINDING]: binding,
          ...((shared || command === COMMANDS.RECEIPT) && {
            [BUS.COMMAND]: command,
          }),
        },
      });
      socket = response.webSocket;
      scoped =
        command === COMMANDS.CHAT &&
        route?.transport !== MANAGED_TRANSPORT.HTTPS &&
        response.headers.get(BUS.MASK_SCOPES) === BUS.maskVersion;
      busy = response.status === STATUS.BUSY;
    } catch {
      if (shared) throw new NoSlot(false);
      return unavailable(inference);
    }
    if (!socket && shared) throw new NoSlot(busy);
    if (!socket) return unavailable(inference);
    return tunnel(
      channel(socket),
      id,
      command,
      body,
      signal,
      inference,
      scoped ? maskScope : undefined,
    );
  };
}
export async function pairBuyer(
  channels: Channels,
  id: string,
  capacity: string | null,
  line: string,
  maskScopes = false,
) {
  const binding = await bridgeBinding(id, capacity, line);
  return channels.getByName(id).fetch(internal + BUS.CONNECT, {
    headers: {
      ...upgrade.headers,
      [BUS.ACCOUNT]: id,
      [BUS.BINDING]: binding,
      ...(maskScopes && { [BUS.MASK_SCOPES]: BUS.maskVersion }),
      ...(capacity !== null && { [BUS.CAPACITY]: capacity }),
    },
  });
}
function replyBudget(command: Command, managed: boolean) {
  if (command === COMMANDS.RECEIPT) return LIMITS.console;
  return managed ? BUS.approvedBytes : LIMITS.answer;
}
function disconnect(peer: BridgeSocket, id: string, cancel: boolean) {
  try {
    if (cancel) peer.send(JSON.stringify({ id, type: WIRE.CANCEL }));
  } catch {}
  try {
    peer.close();
  } catch {}
}
function requestFrame(
  id: string,
  command: Command,
  body: unknown,
  maskScope?: string,
) {
  return JSON.stringify({ id, type: WIRE.REQUEST, command, body, maskScope });
}
export function tunnel(
  peer: BridgeSocket,
  id: string,
  command: Command,
  body: unknown,
  abort: AbortSignal,
  managedInference = false,
  maskScope?: string,
): Promise<Response> {
  return new Promise((resolve) => {
    let closed = false;
    let attempted = false;
    let output: ReadableStreamDefaultController<Uint8Array> | undefined;
    let remaining: number = replyBudget(command, managedInference);
    const timeout = AbortSignal.timeout(
      command === COMMANDS.CHAT ? LIMITS.cliTimeout : LIMITS.controlTimeout,
    );
    const signal = AbortSignal.any([abort, timeout]);
    function close(cancel = false) {
      if (closed) return;
      closed = true;
      signal.removeEventListener('abort', fail);
      disconnect(peer, id, cancel);
    }
    function fail() {
      if (closed) return;
      close(attempted);
      if (output) output.error(Error(ERRORS.UPSTREAM));
      else resolve(unavailable(managedInference && !attempted));
    }
    function dispatch(event: { data: unknown }) {
      if (closed) return;
      const item = frame(event.data);
      if (!item || item.id !== id) return fail();
      if (!output) {
        if (
          item.type !== WIRE.HEAD ||
          (command === COMMANDS.RECEIPT && item.sse)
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
      } else if (item.type === WIRE.CHUNK) {
        const bytes = new TextEncoder().encode(item.data);
        remaining -= bytes.byteLength;
        if (remaining < 0) return fail();
        output.enqueue(bytes);
      } else if (item.type === WIRE.END) {
        output.close();
        close();
      } else fail();
    }
    try {
      peer.on('message', dispatch);
      peer.on('close', fail);
      peer.on('error', fail);
      peer.accept();
      if (closed || signal.aborted) return fail();
      signal.addEventListener('abort', fail, { once: true });
      const request = requestFrame(id, command, body, maskScope);
      if (closed || signal.aborted) return fail();
      attempted = true;
      peer.send(request);
    } catch {
      fail();
    }
  });
}
