import { LIMIT } from './constants';

export async function deliver(
  controller: AbortController,
  send: (signal: AbortSignal) => Promise<boolean>,
) {
  const timer = setTimeout(() => controller.abort(), LIMIT.timeout);
  try {
    const aborted = new Promise<boolean>((resolve) =>
      controller.signal.addEventListener('abort', () => resolve(false), {
        once: true,
      }),
    );
    return (await Promise.race([aborted, send(controller.signal)])) === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
