import { clipboard } from 'electron';

import { createSecretClipboard } from './secret-clipboard';

const secretClipboard = createSecretClipboard(
  {
    write: async (text) => clipboard.writeText(text),
    readText: () => clipboard.readText(),
    clear: () => clipboard.clear(),
  },
  {
    set: (callback, milliseconds) => setTimeout(callback, milliseconds),
    cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
);

export function writeClipboardSecret(text: string) {
  return secretClipboard.write(text);
}

export async function writeClipboardText(text: string, secret: boolean) {
  if (secret) await writeClipboardSecret(text);
  else await clipboard.writeText(text);
}

export function releaseClipboardSecret() {
  return secretClipboard.release();
}
