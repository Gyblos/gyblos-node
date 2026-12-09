import { createHash } from 'node:crypto';

import { SECRET_CLIPBOARD } from './constants';

export type SecretClipboardPort = {
  write(text: string): Promise<void>;
  readText(): Promise<string>;
  clear(): void;
};

export type SecretClipboardClock = {
  set(callback: () => void, milliseconds: number): unknown;
  cancel(handle: unknown): void;
};

export function secretClipboardItem(text: string) {
  const data: Record<string, string | Uint8Array<ArrayBuffer>> = {
    'text/plain': text,
  };
  for (const format of SECRET_CLIPBOARD.WINDOWS_FORMATS)
    data[`electron application/osclipboard;format="${format}"`] =
      new Uint8Array(SECRET_CLIPBOARD.ZERO_DWORD_BYTES);
  return data;
}

function digest(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function createSecretClipboard(
  port: SecretClipboardPort,
  clock: SecretClipboardClock,
) {
  let owned: string | null = null;
  let timer: unknown = null;
  let generation = 0;
  let pending: Promise<unknown> = Promise.resolve();
  function stop() {
    if (timer !== null) clock.cancel(timer);
    timer = null;
  }
  async function clearOwned() {
    stop();
    const expected = owned;
    owned = null;
    if (expected === null) return;
    const current = await port.readText().catch(() => null);
    if (owned !== null || current === null) return;
    if (digest(current) === expected) port.clear();
  }
  async function release() {
    await pending;
    await clearOwned();
  }
  async function expire(expected: string) {
    await pending;
    if (owned === expected) await clearOwned();
  }
  return {
    write(text: string) {
      const current = ++generation;
      const expected = digest(text);
      const task = pending.then(async () => {
        const written = await port.write(text).then(
          () => true,
          () => false,
        );
        if (!written || current !== generation) return written;
        owned = expected;
        stop();
        timer = clock.set(() => {
          void expire(expected);
        }, SECRET_CLIPBOARD.CLEAR_AFTER_MS);
        return true;
      });
      pending = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
    release,
  };
}
