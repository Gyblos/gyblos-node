import type { ReactNode } from 'react';

import { TONE, type Tone } from './status-tone';
import { InlineSpinner } from './UI';

export function Tag({
  tone = TONE.NEUTRAL,
  dot = false,
  busy = false,
  pill = false,
  wrap = false,
  children,
}: {
  tone?: Tone;
  dot?: boolean;
  busy?: boolean;
  pill?: boolean;
  wrap?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      className="pk-tag"
      data-tone={tone}
      data-pill={pill || undefined}
      data-wrap={wrap || undefined}
    >
      {busy ? (
        <InlineSpinner />
      ) : (
        dot && <span className="pk-dot" aria-hidden="true" />
      )}
      {children}
    </span>
  );
}
