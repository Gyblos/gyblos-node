export function createSerialRunner<I, R>(
  execute: (input: I) => Promise<R>,
  droppable: (input: I) => boolean,
): (input: I) => Promise<R> | null {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  return (input: I) => {
    if (pending > 0 && droppable(input)) return null;
    pending += 1;
    const task = tail.then(() => execute(input));
    tail = task.then(
      () => {
        pending -= 1;
      },
      () => {
        pending -= 1;
      },
    );
    return task;
  };
}
