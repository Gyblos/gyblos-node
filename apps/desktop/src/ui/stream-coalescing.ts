export type FrameScheduler = {
  request(callback: () => void): () => void;
};
export type StreamCoalescer = {
  push(text: string, at: number): void;
  flush(): void;
};
export function coalesceDeltas(
  frames: FrameScheduler,
  emit: (text: string, at: number) => void,
): StreamCoalescer {
  let pending = '';
  let arrivedAt = 0;
  let cancelFrame: (() => void) | undefined;
  const deliver = () => {
    if (!pending) return;
    const text = pending;
    const at = arrivedAt;
    pending = '';
    emit(text, at);
  };
  return {
    push(text, at) {
      if (!text) return;
      if (!pending) arrivedAt = at;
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
