import { BUS, COMMANDS, WIRE } from '../constants';
import { record } from '../contract';
import { allowedRequest, frame, pairedPolicy, uuid } from '../wire';

interface Peer {
  readyState: number;
  close(code: number): void;
  send(data: string): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}
interface Sockets<P extends Peer> {
  id: { name?: string };
  getWebSockets(tag?: string): P[];
  getTags(socket: P): string[];
}
function drop(socket: Peer) {
  try {
    socket.close(BUS.RESET);
  } catch {}
}
function bound(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(value);
}
function current(socket: Peer, generation: string) {
  const data = socket.deserializeAttachment();
  return record(data) &&
    data.generation === generation &&
    typeof data.sent === 'boolean'
    ? data
    : undefined;
}
export class Connections<P extends Peer> {
  constructor(private readonly state: Sockets<P>) {}
  private live(tag: string) {
    return this.state
      .getWebSockets(tag)
      .find((peer) => peer.readyState === BUS.OPEN);
  }
  private buyer() {
    const socket = this.live(BUS.BUYER);
    if (!socket) return;
    const data = socket.deserializeAttachment();
    if (
      !record(data) ||
      !uuid(data.generation) ||
      !bound(data.binding) ||
      typeof data.account !== 'string' ||
      !this.matches(data.account)
    )
      return drop(socket);
    const limits = pairedPolicy(data.account, data.capacity);
    if (limits)
      return {
        socket,
        limits,
        generation: data.generation,
        binding: data.binding,
        maskScopes: data.maskScopes === true && !limits.merchant,
      };
    drop(socket);
  }
  private matches(account: string) {
    const name = this.state.id.name;
    return name === undefined || name === account;
  }
  connect(
    account: string | null,
    capacity: string | null,
    binding: string | null,
    maskScopes = false,
  ) {
    if (
      !account ||
      !bound(binding) ||
      !this.matches(account) ||
      !pairedPolicy(account, capacity)
    )
      return;
    for (const socket of this.state.getWebSockets()) drop(socket);
    return {
      tag: BUS.BUYER,
      attachment: {
        account,
        capacity,
        binding,
        maskScopes,
        generation: crypto.randomUUID(),
      },
    };
  }
  call(
    id: string,
    binding: string | null,
    options?: { catalog: boolean; busy: () => void },
  ) {
    if (!uuid(id) || this.live(id)) return;
    const buyer = this.buyer();
    if (!buyer || buyer.binding !== binding) return;
    const catalog = buyer.limits.shared && options?.catalog === true;
    const occupied = this.state
      .getWebSockets()
      .filter(
        (peer) =>
          peer.readyState === BUS.OPEN &&
          peer !== buyer.socket &&
          (!buyer.limits.shared ||
            (current(peer, buyer.generation)?.catalog === true) === catalog),
      );
    if (occupied.length >= buyer.limits.limit) {
      if (buyer.limits.shared) options?.busy();
      return;
    }
    return {
      tag: id,
      maskScopes: buyer.maskScopes,
      attachment: {
        generation: buyer.generation,
        sent: false,
        ...(catalog && { catalog }),
      },
    };
  }
  message(socket: P, raw: string | ArrayBuffer) {
    const tag = this.state.getTags(socket)[0];
    const msg = frame(raw);
    const buyer = this.buyer();
    if (
      !tag ||
      !msg ||
      !buyer ||
      typeof raw !== 'string' ||
      socket.readyState !== BUS.OPEN
    )
      return drop(socket);
    if (tag === BUS.BUYER) {
      if (
        buyer.socket !== socket ||
        msg.type === WIRE.REQUEST ||
        msg.type === WIRE.CANCEL
      )
        return drop(socket);
      const target = this.live(msg.id);
      if (target && current(target, buyer.generation)?.sent === true) {
        try {
          target.send(raw);
        } catch {
          drop(target);
        }
      }
      return;
    }
    const data = current(socket, buyer.generation);
    if (!data || msg.id !== tag || this.live(tag) !== socket)
      return drop(socket);
    if (msg.type === WIRE.REQUEST) {
      if (data.sent || !allowedRequest(buyer.limits, msg)) return drop(socket);
      if (
        buyer.limits.shared &&
        (data.catalog === true) !== (msg.command === COMMANDS.MODELS)
      )
        return drop(socket);
      socket.serializeAttachment({ ...data, sent: true });
    } else if (msg.type === WIRE.CANCEL) {
      if (!data.sent) return drop(socket);
      socket.serializeAttachment({ ...data, sent: false });
      drop(socket);
    } else return drop(socket);
    try {
      buyer.socket.send(raw);
    } catch {
      drop(socket);
    }
  }
  close(socket: P) {
    const tag = this.state.getTags(socket)[0];
    if (tag === BUS.BUYER) {
      const data = socket.deserializeAttachment();
      if (record(data) && uuid(data.generation)) {
        for (const caller of this.state.getWebSockets())
          if (current(caller, data.generation)) drop(caller);
      }
    } else if (tag) {
      const buyer = this.buyer();
      if (buyer && current(socket, buyer.generation)?.sent === true) {
        try {
          buyer.socket.send(JSON.stringify({ id: tag, type: WIRE.CANCEL }));
        } catch {}
      }
    }
    try {
      socket.close(BUS.CLOSE);
    } catch {}
  }
}
