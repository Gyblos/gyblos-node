// Calls the fixed main-process bridge; no wallet credentials or network calls in the renderer.
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  emptyX402,
  parseX402Result,
  X402_ACTION,
  type X402Progress,
  type X402Result,
} from '../x402-model';
import type { PendingPayment } from './pending-payment';
import { setQuestionPhase } from './question-phase';
import { createRunQueue } from './run-queue';
import type { FrameScheduler, StreamCoalescer } from './stream-coalescing';
import { followStream } from './stream-progress';

declare global {
  interface Window {
    desktopX402?: {
      run(input: unknown): Promise<X402Result>;
      onProgress(listener: (value: X402Progress) => void): () => void;
      onPayer(listener: () => void): () => void;
    };
  }
}
const frames: FrameScheduler = {
  request: (callback) => {
    const handle = requestAnimationFrame(callback);
    return () => cancelAnimationFrame(handle);
  },
};
const requestId = (input: unknown) =>
  input && typeof input === 'object' && 'id' in input ? input.id : undefined;
const followed = (
  id: unknown,
  onDelta?: (text: string, arrivedAt: number) => void,
  pending?: PendingPayment,
) =>
  onDelta && window.desktopX402 && id !== undefined
    ? followStream(
        window.desktopX402,
        id,
        frames,
        () => performance.now(),
        onDelta,
        pending?.sellerBusy,
      )
    : undefined;
function useBuyerStatus(
  run: (input: unknown) => Promise<unknown>,
  refresh: () => Promise<boolean>,
) {
  useEffect(() => {
    void run({ action: X402_ACTION.STATUS });
  }, [run]);
  useEffect(() => window.desktopX402?.onPayer(() => void refresh()), [refresh]);
}
export function useX402() {
  const [state, setState] = useState<X402Result>(() => ({
    summary: { ...emptyX402(), available: false, blocked: true },
    policy: null,
  }));
  const [busy, setBusy] = useState(false);
  const [settled, setSettled] = useState(false);
  const runs = useRef(0);
  const [turns] = useState(() => createRunQueue(setBusy, setQuestionPhase));
  const coalescers = useRef(new Map<string, StreamCoalescer>());
  const run = useCallback(
    async (
      input: unknown,
      onDelta?: (text: string, arrivedAt: number) => void,
      pending?: PendingPayment,
    ) => {
      if (!pending) turns.enter();
      else if (!(await turns.next(pending))) return undefined;
      runs.current++;
      const deltaId = requestId(input);
      const answered =
        onDelta &&
        ((text: string, arrivedAt: number) => {
          turns.answering();
          onDelta(text, arrivedAt);
        });
      const follow = followed(deltaId, answered, pending);
      if (follow && deltaId !== undefined)
        coalescers.current.set(String(deltaId), follow.coalescer);
      try {
        if (!window.desktopX402) throw new Error('Buyer bridge unavailable');
        const result = parseX402Result(await window.desktopX402.run(input));
        setState(result);
        return result;
      } catch {
        const error =
          'Local buyer or spending records are unavailable. No further requests can be sent.';
        setState((previous) => ({
          ...previous,
          error,
          summary: { ...previous.summary, available: false, blocked: true },
        }));
        return null;
      } finally {
        follow?.coalescer.flush();
        if (deltaId !== undefined) coalescers.current.delete(String(deltaId));
        follow?.stop();
        turns.leave();
        setSettled(true);
      }
    },
    [turns],
  );
  const flush = useCallback((id: string) => {
    coalescers.current.get(id)?.flush();
  }, []);
  const stop = useCallback(async (id: string) => {
    try {
      await window.desktopX402?.run({ action: X402_ACTION.STOP, id });
    } catch {
      // The original request retains its durable state and reports its own failure.
    }
  }, []);
  const refresh = useCallback(async () => {
    const started = runs.current;
    try {
      const result = parseX402Result(
        await window.desktopX402?.run({ action: X402_ACTION.STATUS }),
      );
      if (runs.current === started) setState(result);
      return true;
    } catch {
      return false;
    }
  }, []);
  useBuyerStatus(run, refresh);
  return { state, busy, settled, run, stop, flush, refresh };
}
export type X402View = ReturnType<typeof useX402>;
