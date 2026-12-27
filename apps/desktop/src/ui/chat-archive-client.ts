// Coordinates local display-history hydration and autosave; never calls model or payment services.
import { ChatArchiveEncoder } from '../chat-archive-incremental';
import {
  parseChatArchiveLoad,
  parseChatArchiveStatus,
  unavailableChatArchive,
  type ChatArchiveLoad,
  type ChatArchivePort,
} from '../chat-archive-model';
import {
  CHAT_STORAGE,
  CHAT_STORAGE_STATE,
  type ChatArchiveState,
} from '../constants';
import type { ChatController } from './chat-controller';

export { ChatArchiveEncoder } from '../chat-archive-incremental';

export class ChatArchiveClient {
  private active = false;
  private generation = 0;
  private sequence = 0;
  private saved = 0;
  private pinsUnavailable = false;
  private readonly encoder = new ChatArchiveEncoder();
  private blocked = false;
  private remove = () => {};
  private loadTimer: ReturnType<typeof setTimeout> | undefined;
  private pollTimer: ReturnType<typeof setInterval> | undefined;
  constructor(
    private readonly chat: ChatController,
    private readonly bridge: ChatArchivePort | undefined,
    private readonly onState: (state: ChatArchiveState) => void,
  ) {}
  async start() {
    this.active = true;
    this.chat.setRestoring(true);
    this.onState(CHAT_STORAGE_STATE.LOADING);
    const failed: ChatArchiveLoad = {
      ...unavailableChatArchive(),
      archive: null,
    };
    const result = await Promise.race([
      Promise.resolve()
        .then(() => this.bridge?.load())
        .then(parseChatArchiveLoad)
        .catch(() => failed),
      new Promise<ChatArchiveLoad>((resolve) => {
        this.loadTimer = setTimeout(
          () => resolve(failed),
          CHAT_STORAGE.LOAD_TIMEOUT_MS,
        );
      }),
    ]);
    clearTimeout(this.loadTimer);
    if (!this.active) return;
    if (result.archive) this.chat.restoreArchive(result.archive);
    this.chat.setRestoring(false);
    this.generation = result.available ? result.generation : 0;
    this.pinsUnavailable = !!result.pinsUnavailable;
    this.onState(
      result.available ? this.savedState() : CHAT_STORAGE_STATE.UNAVAILABLE,
    );
    this.remove = this.chat.subscribe(this.save);
    this.pollTimer = setInterval(() => {
      void this.refresh();
    }, CHAT_STORAGE.POLL_MS);
  }
  private update = (value: unknown) => {
    if (!this.active || !this.generation) return;
    const result = parseChatArchiveStatus(value);
    if (!result.available || result.generation !== this.generation) {
      this.generation = 0;
      this.onState(CHAT_STORAGE_STATE.UNAVAILABLE);
      return;
    }
    if (result.savedSequence < this.saved) return;
    this.pinsUnavailable = !!result.pinsUnavailable;
    this.saved = result.savedSequence;
    if (!this.blocked) this.markSaved();
  };
  private savedState() {
    return this.pinsUnavailable
      ? CHAT_STORAGE_STATE.PINS_UNAVAILABLE
      : CHAT_STORAGE_STATE.SAVED;
  }
  private markSaved() {
    this.onState(
      this.saved >= this.sequence
        ? this.savedState()
        : CHAT_STORAGE_STATE.SAVING,
    );
  }
  private save = () => {
    if (!this.active || !this.bridge || !this.generation) return;
    const encoded = this.encoder.encode(
      this.chat.getSnapshot(),
      this.generation,
      this.sequence + 1,
    );
    if (!encoded) {
      this.blocked = true;
      this.onState(CHAT_STORAGE_STATE.UNAVAILABLE);
      return;
    }
    this.blocked = false;
    if (!encoded.changed) {
      this.markSaved();
      return;
    }
    this.sequence++;
    this.onState(CHAT_STORAGE_STATE.SAVING);
    void this.bridge
      .save(encoded.request)
      .then(this.update)
      .catch(() => this.update(unavailableChatArchive()));
  };
  async refresh() {
    if (
      this.active &&
      this.bridge &&
      this.generation &&
      this.saved < this.sequence
    ) {
      try {
        this.update(await this.bridge.status());
      } catch {
        this.update(unavailableChatArchive());
      }
    }
  }
  close = () => {
    this.active = false;
    this.remove();
    this.chat.setRestoring(false);
    clearTimeout(this.loadTimer);
    clearInterval(this.pollTimer);
  };
}
