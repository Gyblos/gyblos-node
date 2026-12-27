import type { Http2Stream } from 'node:http2';

const MAX_LENGTH = 0xffffffff;
const BYTE_MAX = 0xff;
const exchanges = new WeakMap<Http2Stream, Exchange>();

function failure() {
  return new Error('HTTPS stream failed');
}

class Exchange {
  private failed = false;
  private reading = false;
  private readable?: () => void;
  private written?: (issue?: Error | null) => void;

  constructor(private readonly stream: Http2Stream) {
    stream.on('error', () => this.fail());
    stream.once('aborted', () => this.fail());
    stream.on('readable', () => this.wake());
    stream.once('end', () => this.wake());
    stream.once('close', () => {
      if (!stream.readableEnded || !stream.writableFinished || this.stopped()) {
        this.fail();
      } else {
        this.wake();
      }
    });
  }

  private stopped() {
    return (
      this.failed ||
      this.stream.aborted ||
      this.stream.readableAborted ||
      !!this.stream.rstCode ||
      !!this.stream.errored
    );
  }

  private wake() {
    const resolve = this.readable;
    this.readable = undefined;
    resolve?.();
  }

  private fail() {
    this.failed = true;
    this.wake();
    this.written?.(failure());
  }

  async cancel() {
    this.fail();
    if (!this.stream.destroyed) this.stream.destroy(failure());
  }

  private async next(length: number) {
    while (true) {
      if (this.stopped()) throw failure();
      const ready = this.stream.readableLength;
      const chunk: unknown = this.stream.read(Math.min(length, ready || 1));
      if (chunk !== null) {
        if (!(chunk instanceof Uint8Array) || !chunk.length) throw failure();
        return chunk;
      }
      if (this.stream.readableEnded) return;
      if (this.stream.destroyed) throw failure();
      await new Promise<void>((resolve) => {
        this.readable = resolve;
      });
    }
  }

  async receive(size: number, exact: boolean, toEnd: boolean) {
    if (
      this.reading ||
      this.stopped() ||
      !Number.isSafeInteger(size) ||
      size < 0 ||
      size > MAX_LENGTH
    ) {
      throw failure();
    }
    this.reading = true;
    try {
      const bytes: number[] = [];
      while (bytes.length < size || toEnd) {
        const chunk = await this.next(Math.max(1, size - bytes.length));
        if (this.stopped()) throw failure();
        if (!chunk) {
          if (exact) throw failure();
          break;
        }
        if (bytes.length + chunk.length > size) {
          await this.cancel();
          throw failure();
        }
        for (const byte of chunk) bytes.push(byte);
        if (!exact && !toEnd) break;
      }
      return bytes;
    } finally {
      this.reading = false;
    }
  }

  async send(bytes?: number[]) {
    if (
      this.written ||
      this.stopped() ||
      !this.stream.writable ||
      this.stream.writableEnded
    ) {
      throw failure();
    }
    if (bytes !== undefined) {
      for (const byte of bytes) {
        if (!Number.isInteger(byte) || byte < 0 || byte > BYTE_MAX)
          throw failure();
      }
    }
    return new Promise<void>((resolve, reject) => {
      const complete = (issue?: Error | null) => {
        if (this.written !== complete) return;
        this.written = undefined;
        if (issue || this.stopped()) {
          this.fail();
          reject(failure());
        } else resolve();
      };
      this.written = complete;
      try {
        if (bytes === undefined) this.stream.end(complete);
        else this.stream.write(new Uint8Array(bytes), complete);
      } catch {
        complete(failure());
      }
    });
  }
}

export function httpsStream(stream: Http2Stream) {
  const exchange = exchanges.get(stream) ?? new Exchange(stream);
  exchanges.set(stream, exchange);
  const cancel = (_code: bigint) => exchange.cancel();
  return {
    recv: {
      read: (size: number) => exchange.receive(size, false, false),
      readExact: (size: number) => exchange.receive(size, true, false),
      readToEnd: (limit: number) => exchange.receive(limit, false, true),
      stop: cancel,
    },
    send: {
      writeAll: (bytes: number[]) => exchange.send(bytes),
      finish: () => exchange.send(),
      reset: cancel,
    },
  };
}
