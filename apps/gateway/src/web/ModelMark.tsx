import type { ReactNode } from 'react';

import { markFamily } from './view';

const marks = '/models/';

export function ModelName({
  model,
  children,
}: {
  model: string;
  children?: ReactNode;
}) {
  const family = markFamily(model);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span
        aria-hidden="true"
        className="grid size-8 shrink-0 place-items-center rounded-lg border bg-card text-xs font-medium text-muted-foreground uppercase"
      >
        {family ? (
          <img src={marks + family + '.svg'} alt="" className="size-4.5" />
        ) : (
          model.slice(0, 1)
        )}
      </span>
      <div className="min-w-0">
        <strong className="data-name max-sm:max-w-[31vw]" title={model}>
          {model}
        </strong>
        {children}
      </div>
    </div>
  );
}
