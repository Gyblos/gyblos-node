import type { ReactNode } from 'react';

import type { RangeDays, RangeSection } from '../lib/range';
import { TextLink } from './board/text-link';
import { RangeControl } from './range-control';
import { SectionHelp } from './section-help';

export function SectionTitle({
  title,
  meta,
  id,
  help,
  range,
  all,
}: {
  title: string;
  meta?: ReactNode;
  id?: string;
  help?: string;
  all?: { href: string; label: string };
  range?: { section: RangeSection; days: RangeDays };
}) {
  return (
    <div
      id={id}
      className="mt-10 mb-3 flex scroll-mt-4 flex-wrap items-baseline justify-between gap-2"
    >
      <div className="flex items-center gap-2">
        <h2 className="text-title-3-medium">{title}</h2>
        {help ? <SectionHelp title={title} text={help} /> : null}
      </div>
      {meta || range || all ? (
        <div className="ms-auto flex flex-wrap items-center gap-3">
          {meta ? (
            <span className="font-mono text-xs text-dim">{meta}</span>
          ) : null}
          {range ? <RangeControl {...range} /> : null}
          {all ? <TextLink href={all.href}>{all.label}</TextLink> : null}
        </div>
      ) : null}
    </div>
  );
}
