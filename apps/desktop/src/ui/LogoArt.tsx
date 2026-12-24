import { useEffect, useRef } from 'react';

import type { ModelFamily } from '@gyblos/protocol/model-family';

import { modelMarkUrl } from './model-mark';

const LOGO_ART = {
  columns: 22,
  cellRatio: 0.6,
  samples: 6,
  ramp: ' .:-=+*#%@',
  shade: 0.45,
  morphMs: 360,
  spread: 0.5,
  channels: 4,
  alpha: 3,
  opaque: 255,
} as const;
const LOGO_ROWS = Math.round(LOGO_ART.columns * LOGO_ART.cellRatio);
const logoLevels = new Map<ModelFamily, Promise<number[]>>();
async function readLogo(family: ModelFamily) {
  const { columns, samples, ramp, shade, channels, alpha, opaque } = LOGO_ART;
  const image = new Image(columns * samples, LOGO_ROWS * samples);
  image.src = modelMarkUrl(family);
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return [];
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  return Array.from({ length: columns * LOGO_ROWS }, (_level, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    let ink = 0;
    for (let y = row * samples; y < (row + 1) * samples; y++)
      for (let x = column * samples; x < (column + 1) * samples; x++)
        ink += data[(y * canvas.width + x) * channels + alpha] ?? 0;
    const light =
      shade + ((1 - shade) * (column / columns + 1 - row / LOGO_ROWS)) / 2;
    return Math.ceil(
      (ink / (opaque * samples * samples)) * light * (ramp.length - 1),
    );
  });
}
function logoOf(family: ModelFamily) {
  const known = logoLevels.get(family);
  if (known) return known;
  const levels = readLogo(family).catch(() => []);
  logoLevels.set(family, levels);
  return levels;
}
const logoText = (levels: readonly number[]) =>
  Array.from({ length: LOGO_ROWS }, (_line, row) =>
    levels
      .slice(row * LOGO_ART.columns, (row + 1) * LOGO_ART.columns)
      .map((level) => LOGO_ART.ramp[level] ?? ' ')
      .join(''),
  ).join('\n');
function morphLogo(
  from: readonly number[],
  to: readonly number[],
  progress: number,
) {
  const { columns, spread } = LOGO_ART;
  return to.map((level, index) => {
    const before = from[index] ?? 0;
    const delay = ((index % columns) / columns) * spread;
    const local = Math.min(1, Math.max(0, (progress - delay) / (1 - spread)));
    return Math.round(before + (level - before) * local);
  });
}
export function LogoArt({ family }: { family: ModelFamily }) {
  const art = useRef<HTMLPreElement>(null);
  const shown = useRef<readonly number[]>([]);
  useEffect(() => {
    let current = true;
    let frame = 0;
    const paint = (levels: readonly number[]) => {
      shown.current = levels;
      if (art.current) art.current.textContent = logoText(levels);
    };
    void logoOf(family).then((target) => {
      if (!current) return;
      const from = shown.current;
      if (
        !from.length ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      ) {
        paint(target);
        return;
      }
      const start = performance.now();
      const step = (now: number) => {
        const progress = Math.min(
          1,
          Math.max(0, now - start) / LOGO_ART.morphMs,
        );
        paint(morphLogo(from, target, progress));
        if (progress < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    });
    return () => {
      current = false;
      cancelAnimationFrame(frame);
    };
  }, [family]);
  return <pre ref={art} className="logo-art" aria-hidden="true" />;
}
