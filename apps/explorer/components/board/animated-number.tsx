'use client';

import NumberFlow from '@number-flow/react';

import { MOTION, type Figure } from './constants';
import { figureText, flowFormat } from './figure-text';

const LOCALE = 'en-US';
const ROLL = { duration: MOTION.figureMs, easing: MOTION.easing };
const FADE = { duration: MOTION.fadeMs, easing: 'ease-out' };

const spoken = (figure: Figure) => figureText(figure.value, figure.kind);

export function Flow({ figure }: { figure: Figure | null }) {
  if (!figure) return <span className="text-dim">–</span>;
  const { value, kind, prefix, suffix } = figure;
  const amount = Number(value);
  if (kind === 'price' && amount === 0)
    return <span className="text-free-ink">Free</span>;
  if (kind === 'average' && spoken(figure).startsWith('<'))
    return <>{spoken(figure)}</>;
  return (
    <NumberFlow
      value={value}
      locales={LOCALE}
      format={flowFormat(value, kind)}
      transformTiming={ROLL}
      spinTiming={ROLL}
      opacityTiming={FADE}
      {...(prefix ? { prefix } : {})}
      {...(suffix ? { suffix } : {})}
    />
  );
}
