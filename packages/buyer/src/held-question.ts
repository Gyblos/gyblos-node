import type { AnswerClock } from '@gyblos/node/buyer-quote-execution';
import { idleTimeout } from '@gyblos/runtime/idle-timeout';

import type { ChatRequestDispatch } from './model-routes';

export function answerClock(milliseconds: number, external?: AbortSignal) {
  const late = new AbortController();
  const expire = () =>
    late.abort(new DOMException('Request timed out', 'TimeoutError'));
  const signal = AbortSignal.any([
    late.signal,
    ...(external ? [external] : []),
  ]);
  return { ...idleTimeout(expire, milliseconds), signal };
}

export function heldQuestion(
  dispatch: ChatRequestDispatch | undefined,
  wait: { extend(ms: number): void } | undefined,
  clock?: AnswerClock,
) {
  const hold = dispatch?.hold;
  return (
    hold &&
    (() => {
      const resume = hold();
      const since = performance.now();
      clock?.pause();
      return () => {
        wait?.extend(performance.now() - since);
        clock?.refresh();
        resume();
      };
    })
  );
}
