import { useEffect, useId, useRef, useState, type PointerEvent } from 'react';

import { BUTTON_VARIANT } from './constants';
import { Button } from './UI';

const HOLD_KEYS: readonly string[] = [' ', 'Enter'];
const MS_PER_SECOND = 1000;
const HOLDING = 'Keep holding…';

function outside(event: PointerEvent<HTMLButtonElement>) {
  const box = event.currentTarget.getBoundingClientRect();
  return (
    event.clientX < box.left ||
    event.clientX > box.right ||
    event.clientY < box.top ||
    event.clientY > box.bottom
  );
}

export function HoldButton({
  label,
  holdMs,
  onComplete,
  disabled = false,
}: {
  label: string;
  holdMs: number;
  onComplete(): void;
  disabled?: boolean;
}) {
  const hintId = useId();
  const [holding, setHolding] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const start = () => {
    if (disabled || timer.current !== undefined) return;
    setHolding(true);
    setAnnouncement(HOLDING);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setHolding(false);
      setAnnouncement('');
      onComplete();
    }, holdMs);
  };
  const stop = () => {
    if (timer.current === undefined) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
    setAnnouncement('Released early. Nothing was shown.');
  };
  return (
    <span className="ui-hold-wrap">
      <Button
        variant={BUTTON_VARIANT.DANGER}
        className="ui-hold"
        data-holding={holding ? 'true' : 'false'}
        aria-describedby={hintId}
        disabled={disabled}
        onPointerDown={(event) => {
          if (event.button === 0) start();
        }}
        onPointerMove={(event) => {
          if (outside(event)) stop();
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onBlur={stop}
        onKeyDown={(event) => {
          if (!HOLD_KEYS.includes(event.key)) return;
          event.preventDefault();
          if (!event.repeat) start();
        }}
        onKeyUp={(event) => {
          if (!HOLD_KEYS.includes(event.key)) return;
          event.preventDefault();
          stop();
        }}
      >
        <span
          className="ui-hold-fill"
          aria-hidden="true"
          style={{ transitionDuration: holding ? holdMs + 'ms' : '0ms' }}
        />
        {holding ? HOLDING : label}
      </Button>
      <small id={hintId} className="ui-help-text">
        Press and hold for {holdMs / MS_PER_SECOND} seconds.
      </small>
      <span className="ui-hold-status sr-only" role="status">
        {announcement}
      </span>
    </span>
  );
}
