import { useEffect, useState } from 'react';

import type { X402Summary } from '../x402-model';
import { knownCharges } from '../x402-uncharged';
import type { ChatController } from './chat-controller';
import type { ChatSession } from './chat-state';
import { CHAT_PREVIEW } from './constants';

type Props = {
  chat: ChatController;
  online: boolean;
  free: boolean;
  modelId: string;
  sessions: readonly ChatSession[];
  loadingHistory: boolean;
  summary?: X402Summary;
  onBusyChange: (busy: boolean) => void;
};

export function useChatBridge({
  chat,
  online,
  free,
  modelId,
  sessions,
  loadingHistory,
  summary,
  onBusyChange,
}: Props) {
  const [modelPulse, setModelPulse] = useState(false);

  useEffect(
    () =>
      chat.attachScheduler({
        schedule(callback, delay) {
          const timer = window.setTimeout(callback, delay);
          return () => window.clearTimeout(timer);
        },
      }),
    [chat],
  );
  useEffect(() => chat.setOnline(online), [chat, online]);
  useEffect(() => {
    onBusyChange(
      loadingHistory ||
        sessions.some((item) => !!item.run || !!item.paymentRun),
    );
  }, [sessions, onBusyChange, loadingHistory]);
  useEffect(() => {
    if (summary && !loadingHistory) chat.recordCharges(knownCharges(summary));
  }, [chat, summary, sessions, loadingHistory]);
  useEffect(() => chat.modelChanged(free), [chat, modelId, free]);
  useEffect(() => {
    setModelPulse(true);
    const timer = window.setTimeout(
      () => setModelPulse(false),
      CHAT_PREVIEW.MODEL_PULSE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [modelId]);

  return modelPulse;
}
