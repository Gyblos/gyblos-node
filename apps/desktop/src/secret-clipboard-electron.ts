import { clipboard, ClipboardItem } from 'electron';

import { SECRET_CLIPBOARD } from './constants';
import { createSecretClipboard } from './secret-clipboard';

const WINDOWS_HISTORY_FORMATS = [
  'CanIncludeInClipboardHistory',
  'CanUploadToCloudClipboard',
  'ExcludeClipboardContentFromMonitorProcessing',
] as const;

function concealedText(text: string) {
  const excluded = new Blob([new Uint8Array(4)]);
  const types: Record<string, string | Blob> = { 'text/plain': text };
  for (const format of WINDOWS_HISTORY_FORMATS)
    types[`electron application/osclipboard;format="${format}"`] = excluded;
  return new ClipboardItem(types);
}

async function writeSecretText(text: string) {
  if (process.platform !== 'win32') return clipboard.writeText(text);
  try {
    await clipboard.write([concealedText(text)]);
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

export function releaseClipboardSecret() {
  return secretClipboard.release();
}
