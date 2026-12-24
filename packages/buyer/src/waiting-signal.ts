import type { ServerResponse } from 'node:http';

const WAITING_SIGNAL = { comment: ':\n\n', quietMs: 240_000 } as const;

export function waitingSignal(
  response: ServerResponse,
  signal: AbortSignal,
  head: (() => void) | undefined,
) {
  let timer: NodeJS.Timeout | undefined;
  const close = () => clearTimeout(timer);
  const send = () => {
    if (signal.aborted || response.destroyed || response.writableEnded) return;
    if (!response.writableNeedDrain) {
      head?.();
      response.write(WAITING_SIGNAL.comment);
    }
    rest();
  };
  const rest = () => {
    close();
    if (head) timer = setTimeout(send, WAITING_SIGNAL.quietMs);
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
