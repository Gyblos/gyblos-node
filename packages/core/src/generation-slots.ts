export interface CheckPlace {
  readonly replaced: boolean;
  readonly settled: Promise<void>;
  free(): void;
}
export interface RequestPlace {
  readonly ready: Promise<void> | undefined;
  free(): void;
}
interface Check extends CheckPlace {
  yields: () => boolean;
  replace(): RequestPlace;
}

export class GenerationSlots {
  private taken = 0;
  private readonly checks = new Set<Check>();
  private readonly waiting = new Set<() => void>();
  constructor(private readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError('A seller needs one slot.');
  }
  get full() {
    return this.taken >= this.limit && !this.yielding();
  }
  take(required?: CheckPlace): RequestPlace | undefined {
    if (required && !required.replaced) {
      for (const check of this.checks)
        if (check === required && check.yields()) return check.replace();
      return undefined;
    }
    if (this.taken < this.limit)
      return { ready: required?.settled, free: this.hold() };
    const place = this.yielding()?.replace();
    if (!required || !place) return place;
    return {
      ready: Promise.all([required.settled, place.ready]).then(() => undefined),
      free: place.free,
    };
  }
  takeForCheck(
    cancel: () => void,
    yields: () => boolean,
  ): CheckPlace | undefined {
    if (this.taken >= this.limit) return undefined;
    const release = this.hold();
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    let replaced = false;
    let open = 2;
    const leave = () => {
      if (--open === 0) release();
    };
    const check: Check = {
      settled,
      yields,
      get replaced() {
        return replaced;
      },
      free: once(() => {
        this.checks.delete(check);
        settle();
        if (!replaced) leave();
        leave();
      }),
      replace: () => {
        replaced = true;
        this.checks.delete(check);
        cancel();
        return { ready: settled, free: once(leave) };
      },
    };
    this.checks.add(check);
    return check;
  }
  wait(wake: () => void) {
    this.waiting.add(wake);
  }
  private yielding() {
    for (const check of this.checks) if (check.yields()) return check;
    return undefined;
  }
  private hold() {
    this.taken++;
    return once(() => {
      this.taken--;
      for (const wake of this.waiting) {
        if (this.taken >= this.limit) break;
        this.waiting.delete(wake);
        wake();
      }
    });
  }
}

function once(run: () => void) {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    run();
  };
}
