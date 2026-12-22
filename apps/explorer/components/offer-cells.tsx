import type { ReactNode } from 'react';

import type { OfferedModel } from '../lib/discovery';
import { usdPerMtok } from '../lib/figures';
import { count } from '../lib/format';
import type { Column } from './data-table';
import { Price } from './ui';

type Pricing = Pick<OfferedModel, 'pricing'>;

export const PRICE_COLUMNS: readonly Column[] = [
  { label: 'Input', right: true, sort: 'input', ascendingFirst: true },
  { label: 'Output', right: true, sort: 'output', ascendingFirst: true },
];
export const CONTEXT_COLUMN: Column = {
  label: 'Context',
  right: true,
  sort: 'context',
};
export const plainColumns = (columns: readonly Column[]) =>
  columns.map(({ label, right, wide }) => ({
    label,
    ...(right ? { right } : {}),
    ...(wide ? { wide } : {}),
  }));

export const offerPrices = ({ pricing }: Pricing) => ({
  input: usdPerMtok(pricing.inputAtomicPerMtok),
  output: usdPerMtok(pricing.outputAtomicPerMtok),
});

export const isFreeOffer = (offer: Pricing) => {
  const { input, output } = offerPrices(offer);
  return input === 0 && output === 0;
};

export const priceCells = (prices: {
  input: number | null;
  output: number | null;
}): ReactNode[] => [
  <Price key="input" value={prices.input} />,
  <Price key="output" value={prices.output} />,
];

export function priceItem({
  input,
  output,
}: {
  input: number | null;
  output: number | null;
}): { value: ReactNode; note?: ReactNode } {
  if (input === null && output === null)
    return { value: <Price value={null} /> };
  if (input === 0 && output === 0) return { value: <Price value={0} /> };
  return {
    value: (
      <>
        <Price value={input} /> <span className="text-dim">in</span>
      </>
    ),
    note: (
      <>
        <Price value={output} /> out
      </>
    ),
  };
}

export const contextText = (tokens: number) => `${count(tokens)} context`;
