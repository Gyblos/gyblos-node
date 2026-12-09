// Calls the fixed main-process bridge; no wallet credentials or network calls in the renderer.
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  emptyX402,
  parseX402Result,
  X402_ACTION,
  type X402Progress,
  type X402Result,
} from '../x402-model';
import { coalesceDeltas, type FrameScheduler } from './stream-coalescing';

declare global {
  interface Window {
    desktopX402?: {
      run(input: unknown): Promise<X402Result>;
      onProgress(listener: (value: X402Progress) => void): () => void;
    };
  }
}
const frames: FrameScheduler = {
  request: (callback) => {
    const handle = requestAnimationFrame(callback);
    return () => cancelAnimationFrame(handle);
  },
};
export function useX402() {
  const [state, setState] = useState<X402Result>(() => ({
    summary: { ...emptyX402(), available: false, blocked: true },
    policy: null,
  }));
  const [busy, setBusy] = useState(false);
  const runs = useRef(0);
  const run = useCallback(
    async (input: unknown, onDelta?: (text: string) => void) => {
      runs.current++;
      setBusy(true);
      let unsubscribe: (() => void) | undefined;
      let listening = true;
      const deltas = onDelta ? coalesceDeltas(frames, onDelta) : undefined;
      try {
        if (!window.desktopX402) throw new Error('Buyer bridge unavailable');
        if (deltas && input && typeof input === 'object' && 'id' in input) {
          const id = input.id;
          unsubscribe = window.desktopX402.onProgress((progress) => {
            if (listening && progress.id === id) deltas.push(progress.text);
          });
        }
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
        deltas?.flush();
        listening = false;
        unsubscribe?.();
        setBusy(false);
      }
    },
    [],
  );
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
    } catch {
      return;
    }
  }, []);
  useEffect(() => {
    void run({ action: X402_ACTION.STATUS });
  }, [run]);
  return { state, busy, run, stop, refresh };
}
export type X402View = ReturnType<typeof useX402>;
