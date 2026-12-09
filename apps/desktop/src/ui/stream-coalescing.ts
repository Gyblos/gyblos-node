export type FrameScheduler = {
  request(callback: () => void): () => void;
};
export type StreamCoalescer = {
  push(text: string): void;
  flush(): void;
};
export function coalesceDeltas(
  frames: FrameScheduler,
  emit: (text: string) => void,
): StreamCoalescer {
  let pending = '';
  let cancelFrame: (() => void) | undefined;
  const deliver = () => {
    if (!pending) return;
    const text = pending;
    pending = '';
    emit(text);
  };
  return {
    push(text) {
      if (!text) return;
      pending += text;
      cancelFrame ??= frames.request(() => {
        cancelFrame = undefined;
        deliver();
      });
    },
    flush() {
      const cancel = cancelFrame;
      cancelFrame = undefined;
      cancel?.();
      deliver();
    },
  };
}
