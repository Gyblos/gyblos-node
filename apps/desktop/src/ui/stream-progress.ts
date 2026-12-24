import { coalesceDeltas, type FrameScheduler } from './stream-coalescing';

export type StreamProgress = { id: unknown } & (
  { text: string } | { sellerBusy: boolean }
);
export type ProgressBridge = {
  onProgress(listener: (value: StreamProgress) => void): () => void;
};
export function followStream(
  bridge: ProgressBridge,
  id: unknown,
  frames: FrameScheduler,
  clock: () => number,
  onDelta: (text: string, arrivedAt: number) => void,
  onSellerBusy?: (busy: boolean) => void,
) {
  let listening = true;
  const coalescer = coalesceDeltas(frames, onDelta);
  const unsubscribe = bridge.onProgress((progress) => {
    if (!listening || progress.id !== id) return;
    if ('text' in progress) coalescer.push(progress.text, clock());
    else onSellerBusy?.(progress.sellerBusy);
  });
  return {
    coalescer,
    stop() {
      listening = false;
      unsubscribe();
    },
  };
}
