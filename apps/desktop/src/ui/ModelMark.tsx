import type { ModelFamily } from '@gyblos/protocol/model-family';

import { modelMarkUrl } from './model-mark';

export function ModelMark({
  family,
  name,
}: {
  family: ModelFamily | null;
  name: string;
}) {
  if (!family)
    return (
      <span className="model-mark" data-model={name} aria-hidden="true">
        {name.slice(0, 1)}
      </span>
    );
  const mask = 'url(' + modelMarkUrl(family) + ') center / contain no-repeat';
  return (
    <span
      className="model-mark"
      data-family={family}
      data-model={name}
      aria-hidden="true"
    >
      <span style={{ mask, WebkitMask: mask }} />
    </span>
  );
}
