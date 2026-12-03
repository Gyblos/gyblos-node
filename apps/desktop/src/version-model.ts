import { controlText } from '@gyblos/protocol/control-validation';

import { DESKTOP_VERSION } from './constants';

export function parseDesktopVersion(value: unknown): string | null {
  try {
    return controlText(value, DESKTOP_VERSION.MAX_CHARACTERS);
  } catch {
    return null;
  }
}

interface VersionOwner {
  contents: unknown;
  mainFrame(): unknown;
}
interface VersionSender {
  sender: unknown;
  senderFrame?: unknown;
}
export function createDesktopVersion(owner: VersionOwner, version: string) {
  return {
    read(event: VersionSender, args: readonly unknown[]): string | null {
      return args.length === 0 &&
        event.sender === owner.contents &&
        event.senderFrame === owner.mainFrame()
        ? version
        : null;
    },
  };
}
