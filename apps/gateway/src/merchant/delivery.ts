import { AGENT_CHAT } from '@gyblos/protocol/constants';

import { ERRORS, LIMITS, SSE } from '../constants';
import { refusal } from './purchase';

export class Delivery {
  private complete!: (response: Response) => void;
  readonly reply = new Promise<Response>((resolve) => {
    this.complete = resolve;
  });
  private output?: ReadableStreamDefaultController<Uint8Array>;
  private remaining: number = LIMITS.answer;
  private closed = false;
  constructor(private readonly stream: boolean) {}
  private start() {
    if (!this.output) {
      const body = new ReadableStream<Uint8Array>({
        start: (out) => {
          this.output = out;
        },
        cancel: () => {
          this.closed = true;
        },
      });
      this.complete(
        new Response(body, {
          headers: { 'content-type': SSE, 'cache-control': 'no-store' },
        }),
      );
    }
    return this.output;
  }
  frame(value: unknown, last = false) {
    if (this.closed) return;
    const suffix = last ? 'data: ' + AGENT_CHAT.STREAM_DONE + '\n\n' : '';
    const bytes = new TextEncoder().encode(
      'data: ' + JSON.stringify(value) + '\n\n' + suffix,
    );
    this.remaining -= bytes.length;
    if (this.remaining < 0 || bytes.length > LIMITS.fragment)
      throw Error(ERRORS.TOO_LARGE);
    this.start()?.enqueue(bytes);
  }
  answer(value: unknown) {
    if (this.closed) return;
    if (this.stream) {
      this.frame(value, true);
      this.output?.close();
    } else this.complete(Response.json(value));
    this.closed = true;
  }
  fail(response = refusal()) {
    if (this.closed) return;
    this.closed = true;
    if (this.output) this.output.error(Error(ERRORS.UPSTREAM));
    else this.complete(response);
  }
}
