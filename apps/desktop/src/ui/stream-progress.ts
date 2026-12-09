import { coalesceDeltas, type FrameScheduler } from './stream-coalescing';

export type StreamProgress = { id: unknown; text: string };
export type ProgressBridge = {
  onProgress(listener: (value: StreamProgress) => void): () => void;
};
export function followStream(
  bridge: ProgressBridge,
  id: unknown,
  frames: FrameScheduler,
  clock: () => number,
  onDelta: (text: string, arrivedAt: number) => void,
) {
  let listening = true;
  const coalescer = coalesceDeltas(frames, onDelta);
  const unsubscribe = bridge.onProgress((progress) => {
    if (listening && progress.id === id) coalescer.push(progress.text, clock());
  });
  return {
    coalescer,
    stop() {
      listening = false;
      unsubscribe();
    },
  };
}
