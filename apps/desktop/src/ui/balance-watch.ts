import { BALANCE_WATCH } from './constants';

type WatchedPage = Pick<
  Document,
  'hidden' | 'addEventListener' | 'removeEventListener'
>;
type WatchedWindow = Pick<Window, 'addEventListener' | 'removeEventListener'>;

const VISIBILITY = 'visibilitychange';
const FOCUS = 'focus';

const adding = new Set<symbol>();
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of [...listeners]) listener();
};

export function addingFunds() {
  const dialog = Symbol();
  adding.add(dialog);
  if (adding.size === 1) notify();
  return () => {
    if (adding.delete(dialog) && adding.size === 0) notify();
  };
}

export function whenVisible(run: () => void, page: WatchedPage = document) {
  if (!page.hidden) {
    run();
    return () => {};
  }
  const cancel = () => page.removeEventListener(VISIBILITY, shown);
  const shown = () => {
    if (page.hidden) return;
    cancel();
    run();
  };
  page.addEventListener(VISIBILITY, shown);
  return cancel;
}

export function whenVisibleAfter(ms: number, run: () => void) {
  let cancel = () => {};
  const timer = setTimeout(() => {
    cancel = whenVisible(run);
  }, ms);
  return () => {
    clearTimeout(timer);
    cancel();
  };
}

export function watchBalance(
  read: () => Promise<string | null>,
  page: WatchedPage = document,
  view: WatchedWindow = window,
) {
  let last: string | null = null;
  let stopped = false;
  let reading = false;
  let returned = false;
  let quick = false;
  let next: ReturnType<typeof setTimeout> | undefined;
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const schedule = (ms?: number) => {
    clearTimeout(next);
    if (stopped || reading || page.hidden) return;
    const pace = quick ? BALANCE_WATCH.addingFundsMs : BALANCE_WATCH.visibleMs;
    next = setTimeout(() => void observe(), ms ?? pace);
  };
  const setPace = () => {
    clearTimeout(quiet);
    quick = !stopped && adding.size > 0;
    if (!quick) return;
    quiet = setTimeout(() => {
      quick = false;
      schedule();
    }, BALANCE_WATCH.quietMs);
  };
  const observe = async () => {
    reading = true;
    returned = false;
    const atomic = await read().catch(() => null);
    reading = false;
    if (atomic !== null) {
      if (last !== null && atomic !== last) setPace();
      last = atomic;
    }
    schedule(returned ? BALANCE_WATCH.returnMs : undefined);
  };
  const changed = () => {
    setPace();
    schedule();
  };
  const back = () => {
    returned = !page.hidden;
    schedule(BALANCE_WATCH.returnMs);
  };
  changed();
  listeners.add(changed);
  page.addEventListener(VISIBILITY, back);
  view.addEventListener(FOCUS, back);
  return () => {
    stopped = true;
    clearTimeout(next);
    clearTimeout(quiet);
    listeners.delete(changed);
    page.removeEventListener(VISIBILITY, back);
    view.removeEventListener(FOCUS, back);
  };
}
