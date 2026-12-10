import { useLayoutEffect, useRef, type RefObject } from 'react';

type Props = {
  activeId: string;
  hasMessages: boolean;
  scroller: RefObject<HTMLDivElement | null>;
};

export function useComposerMotion({ activeId, hasMessages, scroller }: Props) {
  const composer = useRef<HTMLFormElement>(null);
  const composerOrigin = useRef<DOMRect | null>(null);
  const composerMotion = useRef<Animation | null>(null);
  const previousSession = useRef(activeId);
  const conversationMotion = useRef<Animation | null>(null);
  const conversationOpacity = useRef('0');

  function captureComposer() {
    conversationOpacity.current =
      conversationMotion.current?.playState === 'running' && scroller.current
        ? getComputedStyle(scroller.current).opacity
        : '0';
    composerOrigin.current = composer.current?.getBoundingClientRect() ?? null;
  }
  function discardTransition() {
    composerOrigin.current = null;
  }

  useLayoutEffect(() => {
    const origin = composerOrigin.current;
    composerOrigin.current = null;
    composerMotion.current?.cancel();
    conversationMotion.current?.cancel();
    const changedSession = previousSession.current !== activeId;
    previousSession.current = activeId;
    if (!origin || !composer.current) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const target = composer.current.getBoundingClientRect();
    const style = getComputedStyle(composer.current);
    composerMotion.current = composer.current.animate(
      [
        {
          transform: `translate(${origin.x - target.x}px, ${origin.y - target.y}px)`,
        },
        { transform: 'translate(0, 0)' },
      ],
      {
        duration: Number.parseFloat(style.getPropertyValue('--motion-push')),
        easing: style.getPropertyValue('--motion-ease').trim(),
      },
    );
    if (changedSession && scroller.current) {
      conversationMotion.current = scroller.current.animate(
        [{ opacity: conversationOpacity.current }, { opacity: 1 }],
        {
          duration: Number.parseFloat(style.getPropertyValue('--motion-push')),
          easing: style.getPropertyValue('--motion-ease').trim(),
        },
      );
    }
  }, [activeId, hasMessages]);

  return { composer, captureComposer, discardTransition };
}
