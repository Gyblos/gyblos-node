import type {
  DurableObjectState,
  WebSocket as Peer,
} from '@cloudflare/workers-types';

import { BUS, COMMANDS, ERRORS, STATUS, UPGRADE } from '../constants';
import { uuid } from '../wire';
import { Connections } from './connections';
import { problem } from './http';

declare const WebSocketPair: typeof import('@cloudflare/workers-types').WebSocketPair;
declare const WebSocketRequestResponsePair: typeof import('@cloudflare/workers-types').WebSocketRequestResponsePair;

export class BuyerBridge {
  private readonly connections: Connections<Peer>;
  constructor(private readonly state: DurableObjectState) {
    this.connections = new Connections(state);
    state.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair(BUS.PING, BUS.PONG),
    );
  }
  fetch(request: Request) {
    const path = new URL(request.url).pathname;
    const id = path.slice(BUS.CALL.length);
    if (
      path === BUS.CATALOG &&
      request.method === 'GET' &&
      !request.headers.has('upgrade')
    )
      return this.connections.catalog(
        request.headers.get(BUS.BINDING),
        request.signal,
      );
    if (
      request.headers.get('upgrade') !== UPGRADE ||
      (path !== BUS.CONNECT && (!path.startsWith(BUS.CALL) || !uuid(id)))
    )
      return problem(ERRORS.BAD, STATUS.BAD);
    const binding = request.headers.get(BUS.BINDING);
    let busy = false;
    const slot =
      path === BUS.CONNECT
        ? this.connections.connect(
            request.headers.get(BUS.ACCOUNT),
            request.headers.get(BUS.CAPACITY),
            binding,
            request.headers.get(BUS.MASK_SCOPES) === BUS.maskVersion,
          )
        : this.connections.call(id, binding, {
            catalog: request.headers.get(BUS.COMMAND) === COMMANDS.MODELS,
            receipt: request.headers.get(BUS.COMMAND) === COMMANDS.RECEIPT,
            busy: () => {
              busy = true;
            },
          });
    if (busy) return problem(ERRORS.RATE, STATUS.BUSY);
    if (!slot) return problem(ERRORS.UNAVAILABLE, STATUS.DOWN);
    const pair = new WebSocketPair();
    this.state.acceptWebSocket(pair[1], [slot.tag]);
    pair[1].serializeAttachment(slot.attachment);
    const init = {
      status: STATUS.UPGRADE,
      webSocket: pair[0],
      ...('maskScopes' in slot &&
        slot.maskScopes && {
          headers: { [BUS.MASK_SCOPES]: BUS.maskVersion },
        }),
    };
    return new Response(null, init);
  }
  webSocketMessage(socket: Peer, raw: string | ArrayBuffer) {
    this.connections.message(socket, raw);
  }
  webSocketClose(socket: Peer) {
    this.connections.close(socket);
  }
  webSocketError(socket: Peer) {
    this.connections.close(socket);
  }
}
