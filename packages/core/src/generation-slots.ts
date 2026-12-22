export class GenerationSlots {
  private taken = 0;
  constructor(private readonly limit: number = Number.POSITIVE_INFINITY) {
    if (!(limit >= 1)) throw new RangeError('A seller needs one slot.');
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
    };
  }
}
