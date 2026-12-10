import { useLayoutEffect, useRef, useState } from 'react';

import type { ChatMessage } from './chat-state';
import { CHAT_PREVIEW } from './constants';
import { useComposerMotion } from './useComposerMotion';

type Props = {
  active: boolean;
  activeId: string;
  draft: string;
  messages: readonly ChatMessage[];
};

export function useChatScroller({ active, activeId, draft, messages }: Props) {
  const [nearBottom, setNearBottom] = useState(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { composer, captureComposer, discardTransition } = useComposerMotion({
    activeId,
    hasMessages: messages.length > 0,
    scroller,
  });

  function stayFollowing() {
    follow.current = true;
  }
  function followLatest() {
    follow.current = true;
    setNearBottom(true);
  }
  function focusComposer() {
    input.current?.focus();
  }
  function onScroll() {
    const el = scroller.current;
    if (el) {
      const near =
        el.scrollHeight - el.scrollTop - el.clientHeight <
        CHAT_PREVIEW.FOLLOW_THRESHOLD;
      follow.current = near;
      setNearBottom(near);
    }
  }
  function jumpToLatest() {
    follow.current = true;
    setNearBottom(true);
    scroller.current?.scrollTo({
      top: scroller.current.scrollHeight,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
  }

  useLayoutEffect(() => {
    if (!input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = `${Math.min(CHAT_PREVIEW.INPUT_MAX_HEIGHT, Math.max(CHAT_PREVIEW.INPUT_MIN_HEIGHT, input.current.scrollHeight))}px`;
  }, [draft, active]);
  useLayoutEffect(() => {
    if (follow.current && scroller.current)
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages, active]);

  return {
    scroller,
    input,
    composer,
    nearBottom,
    captureComposer,
    discardTransition,
    stayFollowing,
    followLatest,
    focusComposer,
    onScroll,
    jumpToLatest,
  };
}
