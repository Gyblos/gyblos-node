import type {
  DurableObjectState,
  WebSocket as Peer,
} from '@cloudflare/workers-types';

import { BUYER_API } from '@gyblos/protocol/buyer-api';

import {
  BUS,
  ERRORS,
  MANAGED_ACCOUNT_PREFIX,
  STATUS,
  UPGRADE,
  WIRE,
} from '../constants';
import { frame, uuid } from '../wire';
import { tunnel, type BridgeSocket } from './broker';
import { problem } from './http';
import type { GatewayPorts } from './types';

declare const WebSocketPair: typeof import('@cloudflare/workers-types').WebSocketPair;
declare const WebSocketRequestResponsePair: typeof import('@cloudflare/workers-types').WebSocketRequestResponsePair;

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
export function bridgePort(channels: Channels): GatewayPorts['bridge'] {
  return async (account, command, body, signal) => {
    const id = crypto.randomUUID();
    const stub = channels.getByName(account.id);
    const response = await stub.fetch(internal + BUS.CALL + id, upgrade);
    if (!response.webSocket) {
      if (account.id.startsWith(MANAGED_ACCOUNT_PREFIX))
        return Response.json(
          { error: { [BUYER_API.NEVER_SENT_FIELD]: true } },
          { status: STATUS.DOWN },
        );
      return problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
    }
    return tunnel(channel(response.webSocket), id, command, body, signal);
  };
}
export function pairBuyer(channels: Channels, id: string) {
  return channels.getByName(id).fetch(internal + BUS.CONNECT, upgrade);
}
function drop(socket: Peer) {
  try {
    socket.close(BUS.RESET);
  } catch {}
}
export class BuyerBridge {
  constructor(private readonly state: DurableObjectState) {
    state.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(BUS.PING, BUS.PONG),
    );
  }
  private live(tag: string) {
    return this.state
      .getWebSockets(tag)
      .find((socket) => socket.readyState === BUS.OPEN);
  }
  fetch(request: Request) {
    const path = new URL(request.url).pathname;
    if (request.headers.get('upgrade') !== UPGRADE)
      return problem(ERRORS.BAD, STATUS.BAD);
    let tag: string;
    if (path === BUS.CONNECT) {
      for (const socket of this.state.getWebSockets()) drop(socket);
      tag = BUS.BUYER;
    } else {
      const id = path.slice(BUS.CALL.length);
      if (!path.startsWith(BUS.CALL) || !uuid(id))
        return problem(ERRORS.BAD, STATUS.BAD);
      if (
        !this.live(BUS.BUYER) ||
        this.state.getWebSockets().length > BUS.maxActive
      )
        return problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
      tag = id;
    }
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1], [tag]);
    const init = { status: STATUS.UPGRADE, webSocket: pair[0] };
    return new Response(null, init);
  }
  webSocketMessage(socket: Peer, raw: string | ArrayBuffer) {
    const tag = this.state.getTags(socket)[0];
    const msg = frame(raw);
    if (!tag || !msg || typeof raw !== 'string') return drop(socket);
    if (tag === BUS.BUYER) {
      const target = this.live(msg.id);
      if (target) {
        try {
          target.send(raw);
        } catch {
          drop(target);
        }
      }
    } else {
      if (
        msg.id !== tag ||
        (msg.type !== WIRE.REQUEST && msg.type !== WIRE.CANCEL)
      )
        return drop(socket);
      const buyer = this.live(BUS.BUYER);
      if (!buyer) return drop(socket);
      try {
        buyer.send(raw);
      } catch {
        drop(socket);
      }
    }
  }
  webSocketClose(socket: Peer) {
    const tag = this.state.getTags(socket)[0];
    const buyer = this.live(BUS.BUYER);
    if (tag === BUS.BUYER) {
      if (!buyer) for (const caller of this.state.getWebSockets()) drop(caller);
    } else if (buyer && tag) {
      try {
        buyer.send(JSON.stringify({ id: tag, type: WIRE.CANCEL }));
      } catch {}
    }
    try {
      socket.close(BUS.CLOSE);
    } catch {}
  }
  webSocketError(socket: Peer) {
    this.webSocketClose(socket);
  }
}
