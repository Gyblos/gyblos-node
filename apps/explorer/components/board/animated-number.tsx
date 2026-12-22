'use client';

import NumberFlow from '@number-flow/react';

import { FLOW_FORMATS, type FlowKind, type FlowValue } from './constants';

const LOCALE = 'en-US';

export function Flow({ value, kind }: { value: FlowValue; kind: FlowKind }) {
  if (value === null) return <>—</>;
  if (kind === 'price' && Number(value) === 0) return <>Free</>;
  return (
    <NumberFlow value={value} locales={LOCALE} format={FLOW_FORMATS[kind]} />
  );
}
