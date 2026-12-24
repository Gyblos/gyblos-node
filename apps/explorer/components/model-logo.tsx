import type { ModelView } from '../lib/model-catalog';

const SIZES = {
  sm: { tile: 'size-6 text-xs', mark: 'size-[15px]' },
  md: { tile: 'size-8 text-sm', mark: 'size-5' },
  lg: { tile: 'size-12 text-xl', mark: 'size-[30px]' },
} as const;

export function ModelLogo({
  modelId,
  view,
  size = 'sm',
}: {
  modelId: string;
  view: Pick<ModelView, 'family'>;
  size?: keyof typeof SIZES;
}) {
  const { family } = view;
  const { tile, mark } = SIZES[size];
  if (!family)
    return (
      <span
        aria-hidden
        className={`inline-grid shrink-0 place-items-center rounded-[22%] bg-raised text-muted uppercase ${tile}`}
      >
        {modelId.slice(0, 1)}
      </span>
    );
  const mask = `url(/models/${family}.svg) center / contain no-repeat`;
  return (
    <span
      aria-hidden
      className={`inline-grid shrink-0 place-items-center rounded-[22%] bg-raised ${tile}`}
    >
      <span className={`bg-ink ${mark}`} style={{ mask, WebkitMask: mask }} />
    </span>
  );
}
