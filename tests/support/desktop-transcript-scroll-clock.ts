const FRAME_MS = 1000 / 60;

export function stepClockByFrame() {
  const nextFrame = window.requestAnimationFrame.bind(window);
  const frames = new Map<number, FrameRequestCallback>();
  const timers = new Map<number, { at: number; run: () => void }>();
  let now = performance.now();
  let lastId = 0;

  function runDueTimers() {
    for (const [id, timer] of timers) {
      if (timer.at > now) continue;
      timers.delete(id);
      timer.run();
    }
  }
  function runFrames() {
    for (const [id, run] of [...frames]) {
      if (frames.delete(id)) run(now);
    }
  }
  function tick() {
    nextFrame(tick);
    now += FRAME_MS;
    runDueTimers();
    runFrames();
  }

  Object.defineProperty(performance, 'now', { value: () => now });
  Object.assign(window, {
    cancelAnimationFrame: (id: number) => frames.delete(id),
    clearTimeout: (id: number) => timers.delete(id),
    requestAnimationFrame: (run: FrameRequestCallback) => {
      lastId += 1;
      frames.set(lastId, run);
      return lastId;
    },
    setTimeout: (run: () => void, ms = 0) => {
      lastId += 1;
      timers.set(lastId, { at: now + ms, run });
      return lastId;
    },
  });
  nextFrame(tick);
}
