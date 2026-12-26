import type { CHAT_STORAGE } from './constants';

export type ChatArchiveCacheReference = { cacheKey: string };
export type ChatArchiveSaveValue = { cacheKey: string; value: unknown };
export type ChatArchiveSaveMessage =
  ChatArchiveCacheReference | ChatArchiveSaveValue;
export type ChatArchiveSaveConversation =
  ChatArchiveCacheReference | ChatArchiveSaveValue;
export type ChatArchiveSave = {
  generation: number;
  sequence: number;
  archive: {
    version: typeof CHAT_STORAGE.VERSION;
    activeId: string;
    sessions: ChatArchiveSaveConversation[];
  };
};
