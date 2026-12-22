export class GenerationSlots {
  private taken = 0;
  private readonly waiting = new Set<() => void>();
  constructor(private readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError('A seller needs one slot.');
  }
  get full() {
    return this.taken >= this.limit;
  }
  take(): (() => void) | undefined {
    if (this.full) return undefined;
    this.taken++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.taken--;
      for (const wake of this.waiting) {
        if (this.full) break;
        this.waiting.delete(wake);
        wake();
      }
    };
  }
  wait(wake: () => void) {
    this.waiting.add(wake);
  }
  leave(wake: () => void) {
    this.waiting.delete(wake);
  }
}
