import { HTTPS_FAILURES, HttpsPeerError } from './constants';

export class Inbox<T extends object> {
  private entries: T[] = [];
  private receive?: (entry: T | null) => void;
  private closed = false;

  constructor(public limit: number) {}

  push(entry: T) {
    if (this.closed || this.entries.length >= this.limit) return false;
    if (!this.receive) this.entries.push(entry);
    else {
      const take = this.receive;
      this.receive = undefined;
      take(entry);
    }
    return true;
  }

  drop(entry: T) {
    const index = this.entries.indexOf(entry);
    if (index >= 0) this.entries.splice(index, 1);
  }

  async next(): Promise<T | null> {
    if (this.receive) throw new HttpsPeerError(HTTPS_FAILURES.LIMIT);
    if (this.closed) return null;
    const entry = this.entries.shift();
    if (entry) return entry;
    return new Promise((resolve) => {
      this.receive = resolve;
    });
  }

  close() {
    this.closed = true;
    this.entries.length = 0;
    this.receive?.(null);
    this.receive = undefined;
  }
}
