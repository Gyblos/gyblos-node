import { useCallback, useLayoutEffect, useRef, useState } from 'react';

import type { ChatMessage } from './chat-state';
import { CHAT_PREVIEW } from './constants';
import { useComposerMotion } from './useComposerMotion';

type Props = {
  active: boolean;
  activeId: string;
  draft: string;
  messages: readonly ChatMessage[];
};

type Ref<T> = { current: T };

function createSmoothJump(
  scroller: Ref<HTMLDivElement | null>,
  follow: Ref<boolean>,
  setNearBottom: (value: boolean) => void,
) {
  let active = false;
  function stop() {
    active = false;
  }
  function finish() {
    if (!active) return;
    stop();
    const element = scroller.current;
    if (!element) return;
    follow.current = true;
    setNearBottom(true);
    element.scrollTop = element.scrollHeight;
  }
  function jump(element: HTMLDivElement, reduced: boolean) {
    stop();
    const target = element.scrollHeight - element.clientHeight;
    if (!reduced && target - element.scrollTop > 1) active = true;
    element.scrollTo({
      top: element.scrollHeight,
      behavior: reduced ? 'instant' : 'smooth',
    });
  }
  function attach(element: HTMLDivElement) {
    element.addEventListener('scrollend', finish);
    element.addEventListener('wheel', stop, { passive: true });
    element.addEventListener('touchstart', stop, { passive: true });
    return () => {
      element.removeEventListener('scrollend', finish);
      element.removeEventListener('wheel', stop);
      element.removeEventListener('touchstart', stop);
      stop();
    };
  }
  return {
    active: () => active,
    attach,
    jump,
  };
}

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function nearScrollerBottom(element: HTMLDivElement) {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight <
    CHAT_PREVIEW.FOLLOW_THRESHOLD
  );
}

function useSmoothJump(
  activeId: string,
  scroller: Ref<HTMLDivElement | null>,
  follow: Ref<boolean>,
  setNearBottom: (value: boolean) => void,
) {
  const [jump] = useState(() =>
    createSmoothJump(scroller, follow, setNearBottom),
  );
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    return jump.attach(element);
  }, [activeId, jump, scroller]);
  return jump;
}

export function useChatScroller({ active, activeId, draft, messages }: Props) {
  const [nearBottom, setNearBottom] = useState(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const smoothJump = useSmoothJump(activeId, scroller, follow, setNearBottom);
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
  const focusComposer = useCallback(() => {
    input.current?.focus();
  }, []);
  function onScroll() {
    if (smoothJump.active()) return;
    const el = scroller.current;
    if (el) {
      const near = nearScrollerBottom(el);
      follow.current = near;
      setNearBottom(near);
    }
  }
  function jumpToLatest() {
    follow.current = true;
    setNearBottom(true);
    const element = scroller.current;
    if (!element) return;
    smoothJump.jump(element, reducedMotion());
  }

  useLayoutEffect(() => {
    if (!input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = `${Math.min(CHAT_PREVIEW.INPUT_MAX_HEIGHT, Math.max(CHAT_PREVIEW.INPUT_MIN_HEIGHT, input.current.scrollHeight))}px`;
  }, [draft, active]);
  useLayoutEffect(() => {
    if (follow.current && scroller.current && !smoothJump.active())
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages, active]);
  useLayoutEffect(() => {
    const element = scroller.current;
    const transcript = element?.querySelector('.chat-transcript');
    if (!element || !transcript) return;
    const observer = new ResizeObserver(() => {
      if (follow.current && !smoothJump.active())
        element.scrollTop = element.scrollHeight;
    });
    observer.observe(transcript);
    return () => observer.disconnect();
  }, [activeId, messages.length > 0]);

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
