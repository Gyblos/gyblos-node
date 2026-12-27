// Synthetic conversation fixtures shared by persistence and autosave lifecycle tests.
import {
  projectChatArchive,
  type ChatArchive,
  type ChatArchiveSave,
} from '@gyblos/desktop/chat-archive-model';
import { ChatController } from '@gyblos/desktop/chat-controller';

export const model = {
  id: 'qwen3:0.6b',
  name: 'Synthetic model',
  free: false,
};
export function conversation() {
  const chat = new ChatController('first', () => 123);
  chat.startPayment('Synthetic question', model, 'paid', 'a'.repeat(64));
  chat.completePayment('first', 'paid', 'Synthetic answer', model);
  chat.setDraft('Unsent draft');
  return chat;
}
export function files() {
  let text: string | undefined;
  return {
    read: async () => text,
    write: async (value: string) => {
      text = value;
    },
  };
}
export function saveChatArchive<Status>(
  store: { save(value: unknown): Status },
  generation: number,
  sequence: number,
  chat: ChatController,
): Status {
  const archive = projectChatArchive(chat.getSnapshot());
  if (!archive) throw new Error('Synthetic archive invalid');
  return store.save(archiveSave(generation, sequence, archive));
}
export function archiveSave(
  generation: number,
  sequence: number,
  archive: ChatArchive,
): ChatArchiveSave {
  return {
    generation,
    sequence,
    archive: {
      version: archive.version,
      activeId: archive.activeId,
      sessions: archive.sessions.map((session, conversationIndex) => ({
        cacheKey: `s${sequence}-${conversationIndex}`,
        value: {
          id: session.id,
          title: session.title,
          draft: session.draft,
          ...(session.pinned === true && { pinned: true }),
          messages: session.messages.map((message, messageIndex) => ({
            cacheKey: `m${sequence}-${conversationIndex}-${messageIndex}`,
            value: message,
          })),
        },
      })),
    },
  };
}
