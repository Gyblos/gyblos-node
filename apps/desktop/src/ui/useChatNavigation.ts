import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import type { ChatController } from './chat-controller';
import type { PendingSend } from './chat-send';
import { CHAT_PREVIEW } from './constants';
import type { ToolId } from './tools';

type Props = {
  chat: ChatController;
  activeId: string;
  loadingHistory: boolean;
  draft: string;
  setDraft(text: string): void;
  setSelectedTools: Dispatch<SetStateAction<ToolId[]>>;
  setAllowedTools: Dispatch<SetStateAction<ToolId[]>>;
  setPendingSend: Dispatch<SetStateAction<PendingSend | null>>;
  clearDetails(): void;
  scroll: {
    captureComposer(): void;
    followLatest(): void;
    focusComposer(): void;
    stayFollowing(): void;
  };
};

export function useChatNavigation({
  chat,
  activeId,
  loadingHistory,
  draft,
  setDraft,
  setSelectedTools,
  setAllowedTools,
  setPendingSend,
  clearDetails,
  scroll,
}: Props) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    setSelectedTools([]);
    setAllowedTools([]);
    setPendingSend(null);
    clearDetails();
  }, [activeId]);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(
      () => setCopied(''),
      CHAT_PREVIEW.COPY_NOTICE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [copied]);

  function reset(text = '') {
    if (loadingHistory) return;
    scroll.captureComposer();
    const id = crypto.randomUUID();
    chat.newChat(id, text);
    setSelectedTools([]);
    setAllowedTools([]);
    setPendingSend(null);
    clearDetails();
    scroll.followLatest();
  }
  function editFailedQuestion(text: string) {
    if (draft && draft !== text) reset(text);
    else setDraft(text);
    scroll.focusComposer();
  }
  function openSession(id: string) {
    if (id === activeId) {
      setHistoryOpen(false);
      return;
    }
    scroll.captureComposer();
    chat.openChat(id);
    setHistoryOpen(false);
    setSelectedTools([]);
    setAllowedTools([]);
    scroll.stayFollowing();
  }
  async function copy(text: string, id: string) {
    const originSession = activeId;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
    } catch {
      chat.setNotice(
        'Copy is unavailable. You can select the response text instead.',
        originSession,
      );
    }
  }
  return {
    historyOpen,
    setHistoryOpen,
    copied,
    reset,
    editFailedQuestion,
    openSession,
    copy,
  };
}
