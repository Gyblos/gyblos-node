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

function digest(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function createSecretClipboard(
  port: SecretClipboardPort,
  clock: SecretClipboardClock,
  clearAfterMs: number = SECRET_CLIPBOARD.CLEAR_AFTER_MS,
) {
  let owned: string | null = null;
  let timer: unknown = null;
  function stop() {
    if (timer !== null) clock.cancel(timer);
    timer = null;
  }
  async function release() {
    stop();
    const expected = owned;
    owned = null;
    if (expected === null) return;
    const current = await port.readText().catch(() => null);
    if (current !== null && digest(current) === expected) port.clear();
  }
  return {
    async write(text: string) {
      const expected = digest(text);
      stop();
      owned = expected;
      timer = clock.set(() => {
        void release();
      }, clearAfterMs);
      try {
        await port.write(text);
      } catch {
        if (owned === expected) {
          owned = null;
          stop();
        }
        return false;
      }
      return true;
    },
    release,
  };
}
