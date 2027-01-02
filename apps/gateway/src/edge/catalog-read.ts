import {
  BUS,
  COMMANDS,
  ERRORS,
  JSON_TYPE,
  LIMITS,
  STATUS,
  WIRE,
} from '../constants';
import type { Reply } from '../wire';
import { problem } from './http';

type Reader = (data?: string) => void;
export const unavailableCatalog = () =>
  problem(ERRORS.UNAVAILABLE, STATUS.DOWN);

export class CatalogRead {
  readonly id = crypto.randomUUID();
  private readonly readers = new Set<Reader>();
  private readonly timeout = setTimeout(
    () => this.stop(),
    LIMITS.controlTimeout,
  );
  private body?: string;
  private remaining: number = LIMITS.console;

  constructor(
    readonly generation: string,
    private readonly buyer: { send(data: string): void },
    private readonly clear: () => void,
  ) {}

  start() {
    try {
      this.buyer.send(
        JSON.stringify({
          id: this.id,
          type: WIRE.REQUEST,
          command: COMMANDS.MODELS,
          body: {},
        }),
      );
    } catch {
      this.stop(false);
    }
  }

  read(signal: AbortSignal): Promise<Response> {
    if (this.readers.size >= BUS.catalogReaders)
      return Promise.resolve(problem(ERRORS.RATE, STATUS.BUSY));
    return new Promise((resolve) => {
      const abort = () => {
        this.readers.delete(done);
        if (!this.readers.size) this.stop();
        done();
      };
      const done: Reader = (body) => {
        signal.removeEventListener('abort', abort);
        resolve(
          body === undefined
            ? unavailableCatalog()
            : new Response(body, {
                headers: { 'content-type': JSON_TYPE },
              }),
        );
      };
      this.readers.add(done);
      signal.addEventListener('abort', abort, { once: true });
    });
  }

  receive(reply: Reply) {
    if (reply.type === WIRE.FAIL) return this.stop(false);
    if (reply.type === WIRE.HEAD) {
      if (this.body !== undefined || reply.status !== STATUS.OK || reply.sse)
        return this.stop();
      this.body = '';
      return;
    }
    if (this.body === undefined) return this.stop();
    if (reply.type === WIRE.END) return this.finish(this.body);
    if (reply.type !== WIRE.CHUNK || reply.data.length > this.remaining)
      return this.stop();
    this.remaining -= new TextEncoder().encode(reply.data).byteLength;
    if (this.remaining < 0) return this.stop();
    this.body += reply.data;
  }

  stop(cancel = true) {
    this.finish();
    if (cancel) {
      try {
        this.buyer.send(JSON.stringify({ id: this.id, type: WIRE.CANCEL }));
      } catch {}
    }
  }

  private finish(body?: string) {
    clearTimeout(this.timeout);
    this.clear();
    for (const reader of this.readers) reader(body);
    this.readers.clear();
  }
}
