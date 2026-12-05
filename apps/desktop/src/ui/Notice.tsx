import { Info, Warning, X } from '@phosphor-icons/react';
import { useState, type ReactNode } from 'react';

import { TONE, type Tone } from './status-tone';

export function Notice({
  tone = TONE.WARNING,
  dismissible = false,
  children,
}: {
  tone?: Tone;
  dismissible?: boolean;
  children: ReactNode;
}) {
  const [hidden, setHidden] = useState(false);
  if (dismissible && hidden) return null;
  const Glyph = tone === TONE.WARNING || tone === TONE.DANGER ? Warning : Info;
  return (
    <p
      className={'pk-notice' + (dismissible ? ' pk-notice--dismissible' : '')}
      data-tone={tone}
      role="status"
    >
      <Glyph size={15} weight="fill" aria-hidden="true" />
      <span>{children}</span>
      {dismissible ? (
        <button
          type="button"
          className="pk-notice-dismiss"
          aria-label="Dismiss notice"
          onClick={() => setHidden(true)}
        >
          <X size={12} weight="bold" aria-hidden="true" />
        </button>
      ) : null}
    </p>
  );
}
