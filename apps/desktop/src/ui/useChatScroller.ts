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

const SMOOTH_JUMP_STALL_MS = 1000;
const SMOOTH_JUMP_MIN_MS = 240;
const SMOOTH_JUMP_MAX_MS = 1200;
const SMOOTH_JUMP_SQRT_MS = 6;
const SCROLL_POSITION_TOLERANCE_PX = 1;
const UPWARD_SCROLL_INTERRUPTION_PX = 8;

function smoothJumpDuration(distance: number) {
  return Math.min(
    SMOOTH_JUMP_MAX_MS,
    Math.max(SMOOTH_JUMP_MIN_MS, Math.sqrt(distance) * SMOOTH_JUMP_SQRT_MS),
  );
}

function easeInOutCubic(progress: number) {
  if (progress < 1 / 2) {
    const scaled = progress * 2;
    return (scaled * scaled * scaled) / 2;
  }
  const reversed = (1 - progress) * 2;
  return 1 - (reversed * reversed * reversed) / 2;
}

function bottom(element: HTMLDivElement) {
  return element.scrollHeight - element.clientHeight;
}

class SmoothJump {
  private active = false;
  private frame: number | undefined;
  private stall: number | undefined;
  private segmentStart = 0;
  private segmentTarget = 0;
  private segmentStartedAt = 0;
  private segmentDuration = 0;
  private lastWritten: number | null = null;

  constructor(
    private readonly scroller: Ref<HTMLDivElement | null>,
    private readonly follow: Ref<boolean>,
    private readonly setNearBottom: (value: boolean) => void,
  ) {}

  isActive() {
    return this.active;
  }

  clear() {
    if (!this.active) return;
    this.stopAnimation();
  }

  jump(element: HTMLDivElement, reduced: boolean) {
    this.stopAnimation();
    const target = bottom(element);
    if (!reduced && target - element.scrollTop > SCROLL_POSITION_TOLERANCE_PX) {
      this.active = true;
      this.startSegment(element, performance.now());
      this.schedule();
      return;
    }
    element.scrollTo({
      top: element.scrollHeight,
      behavior: 'instant',
    });
  }

  attach(element: HTMLDivElement) {
    const interrupted = () => this.cancel();
    const scrolled = () => {
      if (this.active && this.externallyInterrupted(element)) this.cancel();
    };
    element.addEventListener('scroll', scrolled, { passive: true });
    element.addEventListener('wheel', interrupted, { passive: true });
    element.addEventListener('touchstart', interrupted, { passive: true });
    element.addEventListener('keydown', interrupted);
    element.addEventListener('pointerdown', interrupted);
    return () => {
      element.removeEventListener('scroll', scrolled);
      element.removeEventListener('wheel', interrupted);
      element.removeEventListener('touchstart', interrupted);
      element.removeEventListener('keydown', interrupted);
      element.removeEventListener('pointerdown', interrupted);
      this.clear();
    };
  }

  private cancel() {
    if (!this.active) return;
    this.clear();
    const element = this.scroller.current;
    if (!element) return;
    const near = nearScrollerBottom(element);
    this.follow.current = near;
    this.setNearBottom(near);
  }

  private stopAnimation() {
    this.active = false;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    if (this.stall !== undefined) window.clearTimeout(this.stall);
    this.stall = undefined;
    this.lastWritten = null;
  }

  private armStall() {
    if (this.stall !== undefined) window.clearTimeout(this.stall);
    this.stall = window.setTimeout(
      () => this.cancel(),
      this.segmentDuration + SMOOTH_JUMP_STALL_MS,
    );
  }

  private write(element: HTMLDivElement, top: number) {
    this.lastWritten = top;
    element.scrollTop = top;
  }

  private startSegment(element: HTMLDivElement, now: number) {
    this.segmentStart = element.scrollTop;
    this.segmentTarget = bottom(element);
    this.segmentStartedAt = now;
    this.segmentDuration = smoothJumpDuration(
      this.segmentTarget - this.segmentStart,
    );
    this.lastWritten = this.segmentStart;
    this.armStall();
  }

  private externallyInterrupted(element: HTMLDivElement) {
    return (
      this.lastWritten !== null &&
      element.scrollTop < this.lastWritten - UPWARD_SCROLL_INTERRUPTION_PX
    );
  }

  private schedule() {
    this.frame = requestAnimationFrame((now) => this.step(now));
  }

  private finish(element: HTMLDivElement) {
    this.stopAnimation();
    this.follow.current = true;
    this.setNearBottom(true);
    element.scrollTo({
      top: element.scrollHeight,
      behavior: 'instant',
    });
  }

  private step(now: number) {
    this.frame = undefined;
    if (!this.active) return;
    const element = this.scroller.current;
    if (!element) {
      this.clear();
      return;
    }
    if (this.externallyInterrupted(element)) {
      this.cancel();
      return;
    }
    const progress = Math.min(
      1,
      (now - this.segmentStartedAt) / this.segmentDuration,
    );
    this.write(
      element,
      this.segmentStart +
        (this.segmentTarget - this.segmentStart) * easeInOutCubic(progress),
    );
    if (progress < 1) {
      this.schedule();
      return;
    }
    const target = bottom(element);
    if (target - element.scrollTop > SCROLL_POSITION_TOLERANCE_PX) {
      this.startSegment(element, now);
      this.schedule();
      return;
    }
    this.finish(element);
  }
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
  const [jump] = useState(
    () => new SmoothJump(scroller, follow, setNearBottom),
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
  useLayoutEffect(() => {
    if (!active) smoothJump.clear();
  }, [active, smoothJump]);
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
    if (smoothJump.isActive()) return;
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
    if (follow.current && scroller.current && !smoothJump.isActive())
      scroller.current.scrollTop = scroller.current.scrollHeight;
  }, [messages, active]);
  useLayoutEffect(() => {
    const element = scroller.current;
    const transcript = element?.querySelector('.chat-transcript');
    if (!element || !transcript) return;
    const observer = new ResizeObserver(() => {
      if (follow.current && !smoothJump.isActive())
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
