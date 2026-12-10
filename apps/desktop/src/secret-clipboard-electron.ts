import { clipboard, ClipboardItem } from 'electron';

import { createSecretClipboard, secretClipboardItem } from './secret-clipboard';

function windowsItem(text: string) {
  const types: Record<string, string | Blob> = {};
  for (const [mime, value] of Object.entries(secretClipboardItem(text)))
    types[mime] = typeof value === 'string' ? value : new Blob([value]);
  return new ClipboardItem(types);
}

async function writeSecretText(text: string) {
  if (process.platform !== 'win32') return clipboard.writeText(text);
  try {
    await clipboard.write([windowsItem(text)]);
  } catch {
    await clipboard.writeText(text);
  }
}

const secretClipboard = createSecretClipboard(
  {
    write: writeSecretText,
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
