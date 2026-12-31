// Restricts private conversation IPC to the current owning main frame and exact arity.
import { unavailableChatArchive } from './chat-archive-model';
import type { ChatArchiveStore } from './chat-archive-store';
import type { FrameSender, WindowOwner } from './window-owner';

export function createChatArchiveHandlers(
  store: ChatArchiveStore,
  owner: WindowOwner,
) {
  const accepts = (event: FrameSender) =>
    !owner.destroyed() &&
    event.sender === owner.contents &&
    event.senderFrame === owner.mainFrame();
  return {
    load: (event: FrameSender, args: readonly unknown[]) =>
      accepts(event) && args.length === 0
        ? store.load()
        : Promise.resolve({ ...unavailableChatArchive(), archive: null }),
    save: (event: FrameSender, args: readonly unknown[]) =>
      accepts(event) && args.length === 1
        ? store.save(args[0])
        : unavailableChatArchive(),
    status: (event: FrameSender, args: readonly unknown[]) =>
      accepts(event) && args.length === 0
        ? store.status()
        : unavailableChatArchive(),
  };
}
