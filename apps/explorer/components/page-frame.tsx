import type { ReactNode } from 'react';

import { cx } from './board/cx';
import { TextLink } from './board/text-link';
import { HashScroll } from './hash-scroll';
import { QueryRegion } from './query-region';

export const WRAP = 'mx-auto w-full max-w-[1168px] min-w-0 px-4 md:px-6';

function Body({ children }: { children: ReactNode }) {
  return (
    <main id="main-content" tabIndex={-1} className="pb-11 outline-none md:pb-20">
      <div className={WRAP}>
        <QueryRegion>
          {children}
          <HashScroll />
        </QueryRegion>
      </div>
    </main>
  );
}

export function PageFrame({
  title,
  note,
  actions,
  hidden = false,
  children,
}: {
  title: string;
  note?: ReactNode;
  actions?: ReactNode;
  hidden?: boolean;
  children: ReactNode;
}) {
  return (
    <Body>
      {hidden ? (
        <h1 className="sr-only">{title}</h1>
      ) : (
        <div className="flex flex-wrap items-center gap-2 pt-6 pb-3.5 md:min-h-22 md:pt-9 md:pb-5">
          <h1 className="text-xl font-medium">{title}</h1>
          <span className="text-dim">{note}</span>
          <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
            {actions}
          </div>
        </div>
      )}
      {children}
    </Body>
  );
}

export function DetailFrame({
  mark,
  up,
  kind,
  title,
  code = false,
  aside,
  actions,
  children,
}: {
  mark: ReactNode;
  up: ReactNode | { label: string; href: string };
  kind?: ReactNode;
  title: ReactNode;
  code?: boolean;
  aside?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const list = up && typeof up === 'object' && 'href' in up ? up : null;
  return (
    <Body>
      <div className="flex flex-wrap items-center gap-3.5 pt-6 pb-4 md:flex-nowrap md:gap-4 md:pt-9 md:pb-6">
        {mark}
        <div className="min-w-0 flex-[1_1_60%] md:flex-1">
          <div className="flex gap-1.5 whitespace-nowrap text-dim">
            {list ? (
              <TextLink variant="quiet" href={list.href}>
                {list.label}
              </TextLink>
            ) : (
              (up as ReactNode)
            )}
            {kind ? (
              <>
                <span aria-hidden>/</span>
                <span className="truncate">{kind}</span>
              </>
            ) : null}
          </div>
          <div className="flex min-w-0 items-center gap-1.5">
            <h1
              className={cx(
                'min-w-0 font-medium break-words',
                code
                  ? 'font-mono text-lg leading-7 tracking-tight'
                  : 'text-xl',
              )}
            >
              {title}
            </h1>
            {aside}
          </div>
        </div>
        {actions}
      </div>
      {children}
    </Body>
  );
}
