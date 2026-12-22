import { FLOW_FORMATS, type FlowKind, type FlowValue } from './constants';

const LOCALE = 'en-US';

export function figureText(value: FlowValue, kind: FlowKind): string {
  if (value === null) return 'No observation';
  if (kind === 'price' && Number(value) === 0) return 'Free';
  return new Intl.NumberFormat(LOCALE, FLOW_FORMATS[kind]).format(
    Number(value),
  );
}
