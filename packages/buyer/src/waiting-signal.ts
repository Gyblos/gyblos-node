import type { ServerResponse } from 'node:http';

export const WAITING_SIGNAL = { comment: ':\n\n', quietMs: 240_000 } as const;

export function waitingSignal(
  response: ServerResponse,
  signal: AbortSignal,
  head: () => void,
  next: () => string,
) {
  let timer: NodeJS.Timeout | undefined;
  const close = () => clearTimeout(timer);
  const send = () => {
    if (signal.aborted || response.destroyed || response.writableEnded) return;
    const text = response.writableNeedDrain ? '' : next();
    if (text) {
      head();
      response.write(text);
    }
    rest();
  };
  const rest = () => {
    close();
    timer = setTimeout(send, WAITING_SIGNAL.quietMs);
  };
  rest();
  return { rest, close };
}

export function skipWaiting(pending: string) {
  let rest = pending;
  while (rest.startsWith(WAITING_SIGNAL.comment))
    rest = rest.slice(WAITING_SIGNAL.comment.length);
  return rest;
}
